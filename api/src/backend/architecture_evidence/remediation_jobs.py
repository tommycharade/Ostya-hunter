"""Authorise and reconcile patch-only jobs through the existing agent controller."""

import json
import logging
from datetime import timedelta

from api.db_router import MainRouter
from api.db_utils import rls_transaction
from api.models import AgentJob, ArchitectureDesignRevision, Tenant
from architecture_evidence import agent_access as access
from architecture_evidence.contract import content_digest
from architecture_evidence.remediation_scope import (
    KEY,
    MODE,
    PROFILE,
    STALE_SOURCE_COMMIT,
    RemediationScopeError,
    binding_still_authorised,
    digest_bytes,
)
from architecture_evidence.remediation_transport import (
    RemediationTransport,
    encode_json,
    settings,
)
from architecture_evidence.repository_access import current as check_repository
from architecture_evidence.threat_jobs import AgentJobConflict
from botocore.exceptions import BotoCoreError, ClientError
from celery import shared_task
from django.db import IntegrityError, transaction
from django.utils import timezone

_STATE = AgentJob.State
_ACTIVE = (_STATE.QUEUED, _STATE.DISPATCHING, _STATE.RUNNING, _STATE.CANCEL_REQUESTED)
_LEASE = timedelta(seconds=55)
_POLL = timedelta(seconds=10)
_WINDOW = timedelta(minutes=8)
_SOURCE_REVIEW_REQUIRED = "source-review-required"
_AMBIGUOUS_MAPPING = "ambiguous-mapping"
_CHECKS = {
    "source-digest",
    "private-access-intent",
    "exact-json-change",
    "unrelated-source-bytes-preserved",
    "preserved-access-policy",
    "patch-digest",
}
logger = logging.getLogger(__name__)


def start_remediation_job(tenant, author, revision, key, binding, review):
    if not settings():
        raise RemediationScopeError("Remediation Engineer is unavailable.")
    payload = {
        "scope": binding["scope"],
        "source": binding["source"],
        "source_ref": binding["source_ref"],
    }
    request = content_digest([KEY, MODE, str(revision.pk), str(review.pk), payload])
    query = {"tenant_id": tenant, "author_id": author, "idempotency_key": key}
    now = timezone.now()
    with rls_transaction(tenant):
        access.admit(tenant, author, KEY, key)
        prior = AgentJob.objects.filter(**query).first()
        if prior is not None:
            if prior.request_digest != request:
                raise AgentJobConflict("Use a new request key for this patch proposal.")
            return prior
        try:
            with transaction.atomic():
                return access.create_admitted_job(
                    **query,
                    agent_key=KEY,
                    mode=MODE,
                    revision=revision,
                    revision_digest=review.revision_digest,
                    snapshot_id=review.snapshot_id,
                    snapshot_digest=review.snapshot_digest,
                    evidence_time=review.evidence_time,
                    state=_STATE.QUEUED,
                    deadline_at=now + _WINDOW,
                    next_reconcile_at=now,
                    request_digest=request,
                    input_digest=content_digest(payload),
                    projection=payload,
                    source_refs={
                        "binding_id": binding["binding_id"],
                        "review_id": str(review.pk),
                        "finding_id": binding["scope"]["finding_id"],
                    },
                )
        except IntegrityError:
            prior = AgentJob.objects.filter(**query, request_digest=request).first()
            if prior is not None:
                return prior
            raise AgentJobConflict("A patch proposal is already active.") from None


def cancel_remediation_job(job):
    with rls_transaction(str(job.tenant_id)):
        current = AgentJob.objects.select_for_update().get(
            pk=job.pk, tenant_id=job.tenant_id, agent_key=KEY
        )
        if current.state == _STATE.QUEUED:
            current.state = _STATE.CANCELLED
            current.termination_status = "confirmed"
        elif current.state in (_STATE.DISPATCHING, _STATE.RUNNING):
            current.state = _STATE.CANCEL_REQUESTED
            current.termination_status = "pending"
        else:
            return current
        current.save(update_fields=["state", "termination_status", "updated_at"])
        return current


def _update(job, states, *, current=False, **values):
    conditions = {"deadline_at__gt": timezone.now()} if current else {}
    with rls_transaction(str(job.tenant_id)):
        match = AgentJob.objects.filter(
            pk=job.pk,
            tenant_id=job.tenant_id,
            agent_key=KEY,
            attempt_id=job.attempt_id,
            state__in=states,
            **conditions,
        )
        return access.transition(job, match, values)


def _identity(job, phase):
    return {
        "schema": 1,
        "tenant_id": str(job.tenant_id),
        "job_id": str(job.pk),
        "attempt_id": str(job.attempt_id),
        "phase": phase,
    }


def _artifact(job, transport, phase, name, version=None):
    raw, actual_version = transport.read(job, name, version)
    result = json.loads(raw)
    if not isinstance(result, dict) or any(
        result.get(key) != value for key, value in _identity(job, phase).items()
    ):
        raise ValueError("Unexpected task output identity")
    return result, actual_version


def _prepare(job, transport, execution, phase):
    source_version = execution.get("source_version")
    if not source_version:
        source = job.projection["source"].encode("utf-8")
        if digest_bytes(source) != job.projection["scope"]["source_sha256"]:
            raise ValueError("Frozen source bytes changed")
        source_version = transport.write_once(job, "source.json", source)
    destination = "candidate.json" if phase == "editor" else "verification.json"
    envelope = {
        **_identity(job, phase),
        "scope": job.projection["scope"],
        "source_url": transport.get_url(job, "source.json", source_version),
        "output_url": transport.put_url(job, destination),
    }
    if phase == "validator":
        envelope["candidate_url"] = transport.get_url(
            job, "candidate.json", execution["candidate_version"]
        )
    name = phase + "-manifest.json"
    version = transport.write_once(
        job, name, encode_json(envelope), existing_is_input=True
    )
    return {
        **execution,
        "phase": phase,
        "source_version": source_version,
        "manifest_url": transport.get_url(job, name, version),
    }


def _completion(task, config, phase):
    workers = [item for item in task.get("containers", []) if item["name"] == "worker"]
    if (
        len(workers) != 1
        or workers[0].get("imageDigest") != config.image_digest
        or workers[0].get("exitCode") != 0
        or task.get("taskDefinitionArn") != getattr(config, phase)
    ):
        return None
    return {
        "task_arn": task["taskArn"],
        "image_digest": workers[0]["imageDigest"],
        "exit_code": 0,
        "phase": phase,
    }


def _verified_patch(job, editor, verifier, execution):
    scope = job.projection["scope"]
    patch = editor["patch"]
    patch_sha = digest_bytes(patch.encode("utf-8"))
    source_sha = scope["source_sha256"]
    candidate_sha = digest_bytes(editor["candidate"].encode("utf-8"))
    binding = {
        "profile": PROFILE,
        "base_commit": scope["base_commit"],
        "source_sha256": source_sha,
        "candidate_sha256": candidate_sha,
        "patch_sha256": patch_sha,
    }
    if (
        editor["patch_sha256"] != patch_sha
        or editor["proposal"]["candidate_sha256"] != candidate_sha
        or any(verifier.get(key) != value for key, value in binding.items())
        or set(verifier.get("checks", [])) != _CHECKS
    ):
        raise ValueError("Validator did not verify the exact patch")
    return {
        "patch": patch,
        "finding_id": scope["finding_id"],
        "review_id": job.source_refs["review_id"],
        "repository": scope["repository"],
        "template_path": scope["template_path"],
        "logical_id": scope["logical_id"],
        "verification_check": scope["check_id"],
        "rationale": "Enable S3 Block Public Access on the mapped bucket while preserving its existing private access policy.",
        "verification": {**binding, "checks": verifier["checks"]},
        "workers": {key: execution[key] for key in ("editor", "validator")},
    }


def _stop(job, transport, execution, *, timeout=False):
    task = execution.get("task_arn")
    if task:
        described = transport.describe(task)
        if not described:
            return
        active = [] if described["lastStatus"] == "STOPPED" else [task]
    else:
        active = (
            transport.active_tasks(job, execution["phase"])
            if execution.get("manifest_url")
            else []
        )
    if active:
        for arn in active:
            transport.stop(arn)
        _update(job, _ACTIVE, next_reconcile_at=timezone.now() + _POLL)
        return
    if timeout:
        state, reason = _STATE.TIMED_OUT, "fargate-timeout"
    elif job.failure_code in {_SOURCE_REVIEW_REQUIRED, STALE_SOURCE_COMMIT}:
        state, reason = _STATE.NEEDS_INPUT, job.failure_code
    else:
        state, reason = _STATE.CANCELLED, ""
    _update(
        job,
        _ACTIVE,
        state=state,
        failure_code=reason,
        termination_status="confirmed",
        execution=None,
    )


def _finish(job, transport, execution, phase, task):
    completion = _completion(task, transport.config, phase)
    if completion is None:
        _update(
            job,
            [_STATE.RUNNING],
            state=_STATE.FAILED,
            failure_code="fargate-task-failed",
            execution=None,
        )
        return
    name = "candidate.json" if phase == "editor" else "verification.json"
    output, version = _artifact(job, transport, phase, name)
    if phase == "editor" and output["state"] == "candidate":
        _update(
            job,
            [_STATE.RUNNING],
            current=True,
            state=_STATE.DISPATCHING,
            next_reconcile_at=timezone.now(),
            execution={
                "phase": "validator",
                "source_version": execution["source_version"],
                "candidate_version": version,
                "editor": completion,
            },
        )
        return
    if phase != "validator" or output["state"] != "verified":
        needs_input = output["state"] == "needs_input"
        reason = "verification-failed"
        if needs_input:
            reason = (
                _AMBIGUOUS_MAPPING
                if output.get("reason") == _AMBIGUOUS_MAPPING
                else _SOURCE_REVIEW_REQUIRED
            )
        _update(
            job,
            [_STATE.RUNNING],
            current=True,
            state=_STATE.NEEDS_INPUT if needs_input else _STATE.FAILED,
            failure_code=reason,
            execution=None,
        )
        return
    candidate, _ = _artifact(
        job, transport, "editor", "candidate.json", execution["candidate_version"]
    )
    report = _verified_patch(
        job, candidate, output["verification"], {**execution, "validator": completion}
    )
    if not binding_still_authorised(job):
        _update(
            job,
            [_STATE.RUNNING],
            state=_STATE.CANCEL_REQUESTED,
            next_reconcile_at=timezone.now(),
        )
        return
    check_repository(job.tenant_id, job.source_refs["binding_id"])
    raw = encode_json(report)
    report_version = transport.write_once(job, "report.json", raw)
    _update(
        job,
        [_STATE.RUNNING],
        current=True,
        state=_STATE.SUCCEEDED,
        result=report,
        report_version=report_version,
        report_digest=digest_bytes(raw),
        execution=None,
    )


def _advance(job, transport):
    execution = job.execution or {"phase": "editor"}
    if job.state == _STATE.CANCEL_REQUESTED or not binding_still_authorised(job):
        _stop(job, transport, execution)
        return
    if timezone.now() >= job.deadline_at:
        _stop(job, transport, execution, timeout=True)
        return
    phase = execution["phase"]
    if not execution.get("manifest_url"):
        prepared = _prepare(job, transport, execution, phase)
        _update(
            job,
            [_STATE.DISPATCHING],
            current=True,
            execution=prepared,
            next_reconcile_at=timezone.now(),
        )
        return
    if not execution.get("task_arn"):
        check_repository(job.tenant_id, job.source_refs["binding_id"])
        arn = transport.run(job, phase, execution["manifest_url"])
        _update(
            job,
            [_STATE.DISPATCHING],
            state=_STATE.RUNNING,
            execution={**execution, "task_arn": arn},
            next_reconcile_at=timezone.now() + _POLL,
        )
        _update(
            job,
            [_STATE.CANCEL_REQUESTED],
            execution={**execution, "task_arn": arn},
            next_reconcile_at=timezone.now(),
        )
        return
    task = transport.describe(execution["task_arn"])
    if task and task["lastStatus"] == "STOPPED":
        _finish(job, transport, execution, phase, task)
    else:
        _update(job, [_STATE.RUNNING], next_reconcile_at=timezone.now() + _POLL)


def reconcile_remediation_job(tenant_id, job_id, config):
    with rls_transaction(tenant_id):
        job = (
            AgentJob.objects.select_for_update(skip_locked=True)
            .filter(
                pk=job_id,
                agent_key=KEY,
                tenant_id=tenant_id,
                state__in=_ACTIVE,
                next_reconcile_at__lte=timezone.now(),
            )
            .first()
        )
        if job is None:
            return
        if job.state == _STATE.QUEUED:
            job.state = _STATE.DISPATCHING
        job.next_reconcile_at = timezone.now() + _LEASE
        job.save(update_fields=["state", "next_reconcile_at", "updated_at"])
        job.revision = ArchitectureDesignRevision.objects.select_related(
            "design__provider"
        ).get(pk=job.revision_id, tenant_id=tenant_id)
    try:
        _advance(job, RemediationTransport(config, job))
    except RemediationScopeError as error:
        _update(
            job,
            [_STATE.DISPATCHING, _STATE.RUNNING],
            state=_STATE.CANCEL_REQUESTED,
            failure_code=STALE_SOURCE_COMMIT
            if error.code == STALE_SOURCE_COMMIT
            else _SOURCE_REVIEW_REQUIRED,
            next_reconcile_at=timezone.now(),
        )
    except (ValueError, KeyError, TypeError, AttributeError):
        _update(
            job,
            [_STATE.DISPATCHING, _STATE.RUNNING],
            state=_STATE.FAILED,
            failure_code="invalid-worker-artifact",
            execution=None,
        )
        logger.warning(
            "Remediation job %s rejected an unexpected worker artifact", job.pk
        )
    except (ClientError, BotoCoreError) as error:
        code = (
            error.response["Error"]["Code"]
            if isinstance(error, ClientError)
            else type(error).__name__
        )
        logger.warning("Remediation job %s transport error (%s)", job.pk, code)
        if timezone.now() >= job.deadline_at + timedelta(minutes=2):
            _update(
                job,
                _ACTIVE,
                state=_STATE.TIMED_OUT,
                failure_code="worker-unavailable",
                termination_status="unconfirmed",
                execution=None,
            )


@shared_task(
    name="reconcile-remediation-agent-jobs", queue="celery", ignore_result=True
)
def reconcile_remediation_jobs():
    config = settings()
    if not config:
        return
    tenants = Tenant.objects.using(MainRouter.admin_db).values_list("pk", flat=True)
    for tenant in tenants.iterator(chunk_size=100):
        with rls_transaction(str(tenant)):
            jobs = list(
                AgentJob.objects.filter(
                    tenant_id=tenant,
                    agent_key=KEY,
                    state__in=_ACTIVE,
                    next_reconcile_at__lte=timezone.now(),
                )
                .order_by("next_reconcile_at")
                .values_list("pk", flat=True)[:5]
            )
        for job in jobs:
            reconcile_remediation_job(str(tenant), job, config)
