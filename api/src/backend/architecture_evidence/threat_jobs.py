"""Ostya is the sole owner of threat-review admission, state and publication."""

import logging
import os
from datetime import timedelta

from api.db_router import MainRouter
from api.db_utils import rls_transaction
from api.models import (
    AgentJob,
    ArchitectureDesignRevision,
    ArchitectureSnapshot,
    Finding,
    Tenant,
)
from architecture_evidence import agent_access as access
from architecture_evidence.authorization import may_manage_scan
from architecture_evidence.contract import content_digest
from architecture_evidence.threat_projection import (
    PROFILE,
    ProjectionError,
    compare_assessments,
    freeze_threat_input,
    normalise_assessment,
)
from architecture_evidence.threat_storage import ThreatStorage, transport_config
from botocore.exceptions import BotoCoreError, ClientError
from celery import shared_task
from django.db import IntegrityError, transaction
from django.utils import timezone

AGENT_KEY = "architecture_threat_modeller"
MODE = "design"
EXPECTED_MODEL = "openai.gpt-6-luna"
EXPECTED_ROUTE = f"us-east-1/bedrock-mantle/{EXPECTED_MODEL}"
_STATE = AgentJob.State
_ACTIVE = (_STATE.QUEUED, _STATE.DISPATCHING, _STATE.RUNNING, _STATE.CANCEL_REQUESTED)
_COMPLETE = (_STATE.SUCCEEDED, _STATE.PARTIAL)
_WINDOW = timedelta(minutes=5)
_POLL = timedelta(seconds=10)
_DISPATCH_LEASE = timedelta(seconds=30)
logger = logging.getLogger(__name__)


class AgentJobConflict(ValueError):
    """An idempotency key was reused or the tenant has an active run."""


def enabled_for(tenant_id):
    tenants = {
        item.strip()
        for item in os.getenv("OSTYA_THREAT_MODELLER_TENANTS", "").split(",")
        if item.strip()
    }
    bucket, queue, _role = transport_config()
    return (
        os.getenv("OSTYA_THREAT_MODELLER_ENABLED") == "true"
        and bool(bucket and queue)
        and (not tenants or str(tenant_id) in tenants)
    )


def start_threat_job(tenant_id, author, revision, idempotency_key, baseline=None):
    if not enabled_for(tenant_id):
        raise ProjectionError("Threat Modeller is unavailable.")
    request_digest = content_digest(
        [
            AGENT_KEY,
            MODE,
            str(revision.pk),
            str(baseline.pk) if baseline else None,
            PROFILE,
        ]
    )
    with rls_transaction(tenant_id):
        if (
            str(revision.tenant_id) != str(revision.design.tenant_id)
            or str(revision.tenant_id) != str(tenant_id)
            or content_digest(revision.payload) != revision.digest
        ):
            raise ProjectionError("The saved revision could not be verified.")
        if baseline and (
            str(baseline.tenant_id) != str(tenant_id)
            or baseline.revision.design_id != revision.design_id
            or baseline.agent_key != AGENT_KEY
            or baseline.state not in _COMPLETE
            or not baseline.result
        ):
            raise ProjectionError("Choose a completed review for this design.")

        key = {
            "tenant_id": tenant_id,
            "author_id": author,
            "idempotency_key": idempotency_key,
        }
        access.admit(tenant_id, author, AGENT_KEY, idempotency_key)
        previous = AgentJob.objects.filter(**key).first()
        if previous is not None:
            if previous.request_digest != request_digest:
                raise AgentJobConflict("Use a new request key for a different review.")
            return previous

        design = revision.design
        snapshot = ArchitectureSnapshot.objects.filter(
            tenant_id=tenant_id,
            pk=design.source_snapshot_id,
            scan_id=design.source_scan_id,
            scan__provider_id=design.provider_id,
            digest=design.source_digest,
        ).first()
        if snapshot and content_digest(snapshot.payload) != snapshot.digest:
            snapshot = None
        finding_checks = {}
        if snapshot:
            candidates = [
                row["findingId"]
                for row in snapshot.payload.get("assessments", ())
                if row.get("status") == "FAIL"
            ][:4000]
            finding_checks = {
                str(finding_id): check_id
                for finding_id, check_id in Finding.objects.filter(
                    tenant_id=tenant_id,
                    scan_id=snapshot.scan_id,
                    pk__in=candidates,
                ).values_list("pk", "check_id")
            }
        now = timezone.now()
        evidence_time = snapshot.inserted_at if snapshot else None
        if snapshot:
            evidence_time = timezone.datetime.fromisoformat(
                snapshot.payload["window"]["endedAt"]
            )
        state, failure_code = _STATE.QUEUED, ""
        try:
            projection, refs = freeze_threat_input(
                revision.payload,
                snapshot.payload if snapshot else None,
                scan_current=bool(
                    evidence_time and now - evidence_time <= timedelta(days=7)
                ),
                finding_checks=finding_checks,
            )
        except ProjectionError:
            state, failure_code = _STATE.NEEDS_INPUT, "revision-outside-review-profile"
            projection, refs = {}, {}

        try:
            with transaction.atomic():
                return access.create_admitted_job(
                    **key,
                    agent_key=AGENT_KEY,
                    mode=MODE,
                    revision=revision,
                    revision_digest=revision.digest,
                    snapshot_id=snapshot.pk if snapshot else None,
                    snapshot_digest=snapshot.digest if snapshot else "",
                    evidence_time=evidence_time,
                    projection=projection,
                    input_digest=content_digest(projection),
                    source_refs=refs,
                    baseline=baseline,
                    deadline_at=now + _WINDOW,
                    next_reconcile_at=now,
                    state=state,
                    failure_code=failure_code,
                    request_digest=request_digest,
                )
        except IntegrityError:
            previous = AgentJob.objects.filter(
                **key, request_digest=request_digest
            ).first()
            if previous:
                return previous
            raise AgentJobConflict(
                "A Threat Modeller review is already active."
            ) from None


def cancel_threat_job(tenant_id, job_id):
    with rls_transaction(tenant_id):
        job = AgentJob.objects.select_for_update().get(pk=job_id, tenant_id=tenant_id)
        now = timezone.now()
        if job.state == _STATE.QUEUED:
            job.state = _STATE.CANCELLED
            job.save(update_fields=["state", "updated_at"])
        elif job.state in (_STATE.DISPATCHING, _STATE.RUNNING):
            job.state = _STATE.CANCEL_REQUESTED
            job.termination_status = "pending"
            job.next_reconcile_at = now
            job.save(
                update_fields=[
                    "state",
                    "termination_status",
                    "next_reconcile_at",
                    "updated_at",
                ]
            )
        return job


def _update(job, states, *, require_current=False, **changes):
    with rls_transaction(str(job.tenant_id)):
        match = AgentJob.objects.filter(
            pk=job.pk,
            tenant_id=job.tenant_id,
            attempt_id=job.attempt_id,
            state__in=states,
            **({"deadline_at__gt": timezone.now()} if require_current else {}),
        )
        return access.transition(job, match, changes)


def _authorised(job):
    with rls_transaction(str(job.tenant_id)):
        return (
            access.worker_allowed(job)
            and enabled_for(job.tenant_id)
            and may_manage_scan(
                str(job.tenant_id), job.author_id, job.revision.design.provider
            )
        )


def _validated_report(job, returned):
    if (
        not isinstance(returned, dict)
        or returned.get("version") != 1
        or returned.get("inputDigest") != job.input_digest
    ):
        raise ProjectionError("The worker result does not match this attempt.")
    provenance = returned.get("provenance")
    if not isinstance(provenance, dict) or provenance.get("route") != EXPECTED_ROUTE:
        raise ProjectionError("The worker result has an unapproved inference route.")
    gaps = list(job.projection["gaps"])
    if returned.get("discardedReferences") is True:
        gaps.append("unsupported-model-references")
    assessment = normalise_assessment(returned.get("assessment"), job.source_refs, gaps)
    assessment["provenance"] = {
        "profile": PROFILE,
        "inputDigest": job.input_digest,
        "revisionDigest": job.revision_digest,
        "snapshotDigest": job.snapshot_digest or None,
        "model": EXPECTED_MODEL,
        "route": EXPECTED_ROUTE,
        "workerVersion": str(provenance.get("workerVersion", ""))[:32],
        "contractHash": str(provenance.get("contractHash", ""))[:64],
        "usage": {
            key: provenance["usage"][key]
            for key in ("inputTokens", "outputTokens", "calls", "durationMs")
            if isinstance(provenance.get("usage"), dict)
            and isinstance(provenance["usage"].get(key), int)
            and 0 <= provenance["usage"][key] <= 10_000_000
        },
    }
    if job.baseline_id:
        with rls_transaction(str(job.tenant_id)):
            baseline = job.baseline
            if baseline and baseline.result:
                assessment["comparison"] = compare_assessments(
                    assessment, baseline.result
                )
    return assessment


def _reconcile_attempt(job, storage):
    current = timezone.now()
    if job.state == _STATE.CANCEL_REQUESTED:
        storage.put(job, "control", {"cancelled": True}, once=False)
        if storage.read(job, "candidate") is not None:
            _update(
                job,
                [_STATE.CANCEL_REQUESTED],
                state=_STATE.CANCELLED,
                termination_status="confirmed",
            )
        elif current >= job.deadline_at + timedelta(minutes=2):
            _update(
                job,
                [_STATE.CANCEL_REQUESTED],
                state=_STATE.CANCELLED,
                termination_status="failed",
            )
        return
    if not _authorised(job):
        cancel_threat_job(str(job.tenant_id), job.pk)
        return
    if current >= job.deadline_at:
        _update(
            job,
            [_STATE.DISPATCHING, _STATE.RUNNING],
            state=_STATE.TIMED_OUT,
            termination_status="failed",
            failure_code="review-deadline-exceeded",
        )
        return
    if not job.queue_message_id:
        _update(
            job,
            [_STATE.DISPATCHING],
            queue_message_id=storage.dispatch(job),
            next_reconcile_at=timezone.now() + _POLL,
        )
        return
    claimed = storage.read(job, "claim")
    if claimed is None:
        return
    _update(job, [_STATE.DISPATCHING], state=_STATE.RUNNING)
    returned = storage.read(job, "candidate")
    if returned is None:
        return
    if isinstance(returned, dict) and returned.get("failure"):
        code = returned["failure"]
        if code not in {
            "invalid-input",
            "model-unavailable",
            "invalid-output",
            "deadline",
            "cancelled",
        }:
            code = "invalid-output"
        _update(job, [_STATE.RUNNING], state=_STATE.FAILED, failure_code=code)
        return
    assessment = _validated_report(job, returned)
    version = storage.put(job, "report", assessment)
    if not _authorised(job):
        cancel_threat_job(str(job.tenant_id), job.pk)
        return
    _update(
        job,
        [_STATE.RUNNING],
        require_current=True,
        state=_STATE.PARTIAL
        if assessment["coverage"] == "partial"
        else _STATE.SUCCEEDED,
        result=assessment,
        report_version=version,
        report_digest=content_digest(assessment),
    )


def reconcile_threat_job(tenant_id, job_id):
    with rls_transaction(tenant_id):
        job = (
            AgentJob.objects.select_for_update(skip_locked=True)
            .filter(
                pk=job_id,
                tenant_id=tenant_id,
                agent_key=AGENT_KEY,
                state__in=_ACTIVE,
                next_reconcile_at__lte=timezone.now(),
            )
            .first()
        )
        if job is None:
            return
        if job.state == _STATE.QUEUED:
            job.state = _STATE.DISPATCHING
        job.next_reconcile_at = timezone.now() + _DISPATCH_LEASE
        job.save(update_fields=["state", "next_reconcile_at", "updated_at"])
        if job.state != _STATE.CANCEL_REQUESTED:
            job.revision = ArchitectureDesignRevision.objects.select_related(
                "design__provider"
            ).get(pk=job.revision_id, tenant_id=tenant_id)
    try:
        _reconcile_attempt(job, ThreatStorage(job))
    except (ProjectionError, ValueError, KeyError):
        _update(
            job,
            [_STATE.DISPATCHING, _STATE.RUNNING],
            state=_STATE.FAILED,
            failure_code="invalid-output",
        )
    except (ClientError, BotoCoreError) as error:
        # AWS errors can contain signed URLs or payloads. Record only the exception class.
        logger.warning(
            "Threat job %s transport error (%s)", job.pk, type(error).__name__
        )
        if timezone.now() >= job.deadline_at + timedelta(minutes=2):
            _update(
                job,
                [_STATE.CANCEL_REQUESTED],
                state=_STATE.CANCELLED,
                termination_status="failed",
            )
            _update(
                job,
                [_STATE.DISPATCHING, _STATE.RUNNING],
                state=_STATE.TIMED_OUT,
                failure_code="worker-unavailable",
            )


@shared_task(name="reconcile-threat-agent-jobs", queue="celery", ignore_result=True)
def reconcile_threat_jobs():
    bucket, queue, _role = transport_config()
    if not bucket or not queue:
        return
    tenants = Tenant.objects.using(MainRouter.admin_db).values_list("pk", flat=True)
    for tenant_id in tenants.iterator(chunk_size=100):
        with rls_transaction(str(tenant_id)):
            jobs = list(
                AgentJob.objects.filter(
                    tenant_id=tenant_id,
                    agent_key=AGENT_KEY,
                    state__in=_ACTIVE,
                    next_reconcile_at__lte=timezone.now(),
                )
                .order_by("next_reconcile_at")
                .values_list("pk", flat=True)[:5]
            )
        for job_id in jobs:
            reconcile_threat_job(str(tenant_id), job_id)
