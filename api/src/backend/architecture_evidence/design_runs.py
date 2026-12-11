"""Generate a design revision in the background and promote it conditionally."""

import re
from copy import deepcopy

from api.db_utils import rls_transaction
from api.models import ArchitectureDesign, ArchitectureDesignRun, ArchitectureViewJob
from architecture_evidence.authorization import may_manage_scan
from architecture_evidence.contract import EvidenceContractError, content_digest
from architecture_evidence.design_graph import apply_design_proposal
from architecture_evidence.designs import DesignRevisionConflict, _save
from architecture_evidence.generation import request_architect
from architecture_evidence.profiles import (
    ProfileConflict,
    resolve_profile,
    review_profile,
)
from billiard.exceptions import SoftTimeLimitExceeded
from celery import shared_task
from config.celery import RLSTask
from django.db import transaction
from django.utils import timezone

_STATE = ArchitectureViewJob.State
_ACTIVE = (_STATE.QUEUED, _STATE.RUNNING)
_CREDENTIAL = re.compile(
    r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|-----BEGIN [A-Z ]+PRIVATE KEY-----"
)


def _safe_message(text):
    if _CREDENTIAL.search(text):
        raise EvidenceContractError("Remove credentials from the design request.")
    return text


def start_design_run(tenant_id, design_id, author, base_id, message, profile_choice):
    with rls_transaction(tenant_id):
        design = ArchitectureDesign.objects.select_for_update().get(
            tenant_id=tenant_id, pk=design_id
        )
        base = design.revisions.order_by("-number").first()
        if not base or base.id != base_id:
            raise DesignRevisionConflict(
                "Open the current revision before starting a new design request."
            )
        if content_digest(base.payload) != base.digest:
            raise EvidenceContractError("The base revision could not be verified.")
        message = _safe_message(message)
        choice = profile_choice or base.payload.get("profileChoice", "default")
        profile = resolve_profile(tenant_id, base.payload["graph"]["cloud"], choice)
        active = design.runs.filter(state__in=_ACTIVE).first()
        if active:
            if (
                active.base_revision_id == base_id
                and active.message == message
                and active.profile == profile
            ):
                return active
            raise DesignRevisionConflict(
                "Cancel the running design request before starting another."
            )
        run = ArchitectureDesignRun.objects.create(
            tenant_id=tenant_id,
            design=design,
            base_revision=base,
            author_id=author,
            message=message,
            profile_choice=choice,
            profile=profile,
        )
        transaction.on_commit(lambda: _dispatch(str(tenant_id), str(run.id)))
        return run


def _dispatch(tenant_id, run_id):
    try:
        generate_design_revision.delay(tenant_id=tenant_id, run_id=run_id)
    except Exception:
        _fail(tenant_id, run_id, "queue-unavailable", expected=_STATE.QUEUED)


def cancel_design_run(tenant_id, run_id):
    with rls_transaction(tenant_id):
        ArchitectureDesignRun.objects.filter(
            tenant_id=tenant_id,
            pk=run_id,
            state__in=_ACTIVE,
        ).update(state=_STATE.CANCELLED, updated_at=timezone.now())


def _fail(tenant_id, run_id, code, *, expected=_STATE.RUNNING):
    with rls_transaction(tenant_id):
        ArchitectureDesignRun.objects.filter(
            tenant_id=tenant_id,
            pk=run_id,
            state=expected,
        ).update(state=_STATE.FAILED, failure_code=code, updated_at=timezone.now())


def _projection(run):
    base = run.base_revision.payload
    graph = base["graph"]
    profile = run.profile.get("settings")
    return {
        "cloud": graph["cloud"],
        "resources": [
            {
                "id": f"n{index + 1}",
                "service": f"{item['source']['service']}/{item['source']['kind']}",
                "region": item["source"]["region"],
                "state": item["state"],
            }
            for index, item in enumerate(graph["resources"])
        ],
        "message": run.message,
        "context": [
            {"role": row["role"], "text": _safe_message(row["text"])}
            for row in base["messages"][-4:]
        ],
        "profile": {
            "region": profile["region"],
            "compute": profile["compute"],
            "principles": [_safe_message(text) for text in profile["principles"]],
        }
        if profile
        else None,
    }


def _publish(tenant_id, run, result):
    candidate = deepcopy(run.base_revision.payload)
    graph = apply_design_proposal(
        candidate["graph"], result["plan"], run.base_revision_id
    )
    candidate["graph"] = graph
    candidate["profile"] = run.profile
    candidate["profileChoice"] = run.profile_choice
    candidate["profileReview"] = review_profile(graph, run.profile)
    candidate["messages"].extend(
        [
            {"role": "user", "text": run.message, "authorId": str(run.author_id)},
            {"role": "assistant", "text": result["plan"]["message"]},
        ]
    )
    candidate["model"] = {
        key: result[key]
        for key in ("model", "provider", "route", "contractHash", "plannerVersion")
    }
    with rls_transaction(tenant_id):
        design = ArchitectureDesign.objects.select_for_update().get(
            tenant_id=tenant_id, pk=run.design_id
        )
        active = (
            ArchitectureDesignRun.objects.select_for_update()
            .filter(
                tenant_id=tenant_id,
                pk=run.pk,
                state=_STATE.RUNNING,
            )
            .first()
        )
        if active is None:
            return
        if not may_manage_scan(tenant_id, active.author_id, design.provider):
            _fail(tenant_id, run.pk, "connection-unavailable")
            return
        base = design.revisions.order_by("-number").first()
        if not base or base.pk != active.base_revision_id:
            _fail(tenant_id, run.pk, "revision-conflict")
            return
        revision = _save(tenant_id, design, run.author_id, base.number + 1, candidate)
        active.result_revision = revision
        active.state = _STATE.READY
        active.save(update_fields=["state", "result_revision", "updated_at"])


@shared_task(
    base=RLSTask,
    name="architecture-revise-design",
    queue="celery",
    acks_late=False,
    soft_time_limit=60,
    time_limit=75,
)
def generate_design_revision(tenant_id, run_id):
    with rls_transaction(tenant_id):
        runs = ArchitectureDesignRun.objects.filter(tenant_id=tenant_id, pk=run_id)
        if not runs.filter(state=_STATE.QUEUED).update(
            state=_STATE.RUNNING, updated_at=timezone.now()
        ):
            return
        run = runs.select_related("base_revision", "design__provider").get()
        if not may_manage_scan(tenant_id, run.author_id, run.design.provider):
            _fail(tenant_id, run_id, "connection-unavailable")
            return
    try:
        if content_digest(run.base_revision.payload) != run.base_revision.digest:
            raise EvidenceContractError("Invalid base revision.")
        result, failure = request_architect(_projection(run), suffix="/design")
        if not result:
            _fail(tenant_id, run_id, failure)
            return
        _publish(tenant_id, run, result)
    except SoftTimeLimitExceeded:
        _fail(tenant_id, run_id, "model-timeout")
    except ProfileConflict:
        _fail(tenant_id, run_id, "profile-conflict")
    except (EvidenceContractError, ValueError, TypeError, KeyError):
        _fail(tenant_id, run_id, "invalid-model-result")
