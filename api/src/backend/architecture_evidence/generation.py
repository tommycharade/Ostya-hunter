"""Queue and publish Architect presentations against immutable scan evidence."""

import os
import re

import requests
from api.db_utils import rls_transaction
from api.models import ArchitectureSnapshot, ArchitectureViewJob, Scan
from architecture_evidence.contract import EvidenceContractError, content_digest
from billiard.exceptions import SoftTimeLimitExceeded
from celery import shared_task
from config.celery import RLSTask
from django.db import transaction
from django.utils import timezone

_STATE = ArchitectureViewJob.State
_ACTIVE = (_STATE.QUEUED, _STATE.RUNNING)
_HEX_DIGEST = re.compile(r"[0-9a-f]{64}")
MAX_RESOURCES = 20
MAX_RELATIONSHIPS = 30


def _frozen_selection(snapshot, resource_ids, relationship_ids):
    resources = set(resource_ids)
    if (
        not resources
        or len(resources) != len(resource_ids)
        or len(resources) > MAX_RESOURCES
    ):
        raise EvidenceContractError("Choose between 1 and 20 distinct resources.")
    if (
        len(set(relationship_ids)) != len(relationship_ids)
        or len(relationship_ids) > MAX_RELATIONSHIPS
    ):
        raise EvidenceContractError("Choose up to 30 distinct relationships.")
    if content_digest(snapshot.payload) != snapshot.digest:
        raise EvidenceContractError("The saved evidence no longer verifies.")
    valid_resources = {resource["id"] for resource in snapshot.payload["resources"]}
    valid_edges = {
        edge["id"]
        for edge in snapshot.payload["relationships"]
        if edge["source"] in resources and edge["target"] in resources
    }
    if not resources <= valid_resources or not set(relationship_ids) <= valid_edges:
        raise EvidenceContractError("Selection is outside this evidence snapshot.")
    return {
        "resourceIds": sorted(resource_ids),
        "relationshipIds": sorted(relationship_ids),
    }


def start_architecture_view(
    tenant_id, scan_id, snapshot_id, resource_ids, relationship_ids, *, regenerate=False
):
    with rls_transaction(tenant_id):
        scan = (
            Scan.objects.select_for_update(of=("self",))
            .filter(
                tenant_id=tenant_id,
                pk=scan_id,
                provider__connected=True,
            )
            .first()
        )
        if scan is None:
            raise EvidenceContractError("Architecture evidence is unavailable.")
        snapshot = ArchitectureSnapshot.objects.filter(
            tenant_id=tenant_id,
            scan_id=scan_id,
            pk=snapshot_id,
        ).first()
        if snapshot is None:
            raise EvidenceContractError("Architecture evidence is unavailable.")
        selection = _frozen_selection(snapshot, resource_ids, relationship_ids)
        digest = content_digest([snapshot.digest, selection])
        matches = ArchitectureViewJob.objects.filter(
            tenant_id=tenant_id,
            snapshot=snapshot,
            selection_digest=digest,
        )
        if not regenerate:
            latest = matches.order_by("-inserted_at", "-id").first()
            if latest:
                return latest
        matches.filter(state__in=_ACTIVE).update(
            state=_STATE.CANCELLED, updated_at=timezone.now()
        )
        job = matches.create(
            tenant_id=tenant_id,
            snapshot=snapshot,
            selection_digest=digest,
            selection=selection,
        )
        transaction.on_commit(lambda: _dispatch(str(tenant_id), str(job.id)))
        return job


def cancel_architecture_view(tenant_id, job_id):
    with rls_transaction(tenant_id):
        ArchitectureViewJob.objects.filter(
            tenant_id=tenant_id,
            pk=job_id,
            state__in=_ACTIVE,
        ).update(state=_STATE.CANCELLED, updated_at=timezone.now())


def _dispatch(tenant_id, job_id):
    try:
        generate_architecture_view.delay(tenant_id=tenant_id, job_id=job_id)
    except Exception:
        _finish(tenant_id, job_id, _STATE.QUEUED, failure="queue-unavailable")


def _finish(tenant_id, job_id, expected, *, failure="", result=None):
    with rls_transaction(tenant_id):
        jobs = ArchitectureViewJob.objects.filter(
            tenant_id=tenant_id, pk=job_id, state=expected
        )
        if result:
            if jobs.filter(snapshot__scan__provider__connected=True).update(
                state=_STATE.READY, result=result, updated_at=timezone.now()
            ):
                return
            failure = "connection-unavailable"
        jobs.update(
            state=_STATE.FAILED, failure_code=failure, updated_at=timezone.now()
        )


def _request_presentation(snapshot, selection):
    url = os.environ.get("OSTYA_ARCHITECT_INTERNAL_URL")
    token = os.environ.get("OSTYA_ARCHITECT_INTERNAL_TOKEN")
    if not url or not token or len(token) < 32:
        return None, "model-unavailable"
    try:
        response = requests.post(
            url,
            json={"snapshot": snapshot, **selection},
            headers={"Authorization": f"Bearer {token}"},
            timeout=(3, 49),
            allow_redirects=False,
        )
    except requests.RequestException:
        return None, "model-unavailable"
    if response.status_code in (429, 503):
        return None, "model-unavailable"
    if not response.ok or len(response.content) > 64 * 1024:
        return None, "invalid-model-result"
    try:
        output = response.json()
        if (
            not isinstance(output, dict)
            or not isinstance(output.get("plan"), dict)
            or not all(
                isinstance(output.get(field), str) and 1 <= len(output[field]) <= 100
                for field in ("model", "provider", "route", "plannerVersion")
            )
            or not _HEX_DIGEST.fullmatch(output.get("contractHash", ""))
        ):
            return None, "invalid-model-result"
    except (ValueError, TypeError):
        return None, "invalid-model-result"
    metadata = {
        name: output[name]
        for name in (
            "plan",
            "model",
            "provider",
            "route",
            "plannerVersion",
            "contractHash",
        )
    }
    metadata["rendererVersion"] = "ostya-aws-canvas-v1"
    return metadata, ""


@shared_task(
    base=RLSTask,
    name="architecture-generate-view",
    queue="celery",
    acks_late=False,
    soft_time_limit=60,
    time_limit=75,
)
def generate_architecture_view(tenant_id, job_id):
    with rls_transaction(tenant_id):
        candidate = ArchitectureViewJob.objects.filter(
            tenant_id=tenant_id,
            pk=job_id,
            state=_STATE.QUEUED,
        )
        if not candidate.update(state=_STATE.RUNNING, updated_at=timezone.now()):
            return
        job = ArchitectureViewJob.objects.select_related(
            "snapshot__scan__provider"
        ).get(tenant_id=tenant_id, pk=job_id)
        snapshot, selection = job.snapshot, job.selection
        if not snapshot.scan.provider.connected:
            _finish(tenant_id, job_id, _STATE.RUNNING, failure="connection-unavailable")
            return
        if content_digest(snapshot.payload) != snapshot.digest:
            _finish(tenant_id, job_id, _STATE.RUNNING, failure="invalid-evidence")
            return

    try:
        result, failure = _request_presentation(snapshot.payload, selection)
    except SoftTimeLimitExceeded:
        result, failure = None, "model-timeout"
    _finish(tenant_id, job_id, _STATE.RUNNING, failure=failure, result=result)
