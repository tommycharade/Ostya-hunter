"""Queue and publish Architect presentations against immutable scan evidence."""

import os
import re

import requests
from api.db_utils import rls_transaction
from api.models import ArchitectureSnapshot, ArchitectureViewJob, Scan
from architecture_evidence.authorization import may_manage_scan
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


def freeze_evidence_selection(snapshot, resource_ids, relationship_ids):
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
    tenant_id,
    scan_id,
    snapshot_id,
    resource_ids,
    relationship_ids,
    *,
    author_id,
    regenerate=False,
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
        selection = freeze_evidence_selection(snapshot, resource_ids, relationship_ids)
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
            author_id=author_id,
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


def request_architect(payload, *, suffix=""):
    url = os.environ.get("OSTYA_ARCHITECT_INTERNAL_URL")
    token = os.environ.get("OSTYA_ARCHITECT_INTERNAL_TOKEN")
    if not url or not token or len(token) < 32:
        return None, "model-unavailable"
    try:
        response = requests.post(
            url.rstrip("/") + suffix,
            json=payload,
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


def _request_presentation(snapshot, selection):
    return request_architect({"snapshot": snapshot, **selection})


def _matches_plan(plan, snapshot, selection):
    def label(text, limit):
        return (
            isinstance(text, str)
            and 0 < len(text.strip()) <= limit
            and all(item.isalnum() or item in " /&()._-" for item in text)
        )

    def exact(values, expected):
        return (
            isinstance(values, list)
            and all(isinstance(item, str) for item in values)
            and len(values) == len(expected)
            and set(values) == expected
        )

    if not isinstance(plan, dict) or set(plan) != {
        "title",
        "direction",
        "nodes",
        "connections",
        "primary",
    }:
        return False
    if not label(plan["title"], 70) or plan["direction"] not in ("LR", "TB"):
        return False
    edges = {edge["id"]: edge for edge in snapshot["relationships"]}
    expected = {
        f"e{index + 1}": edges[identity]
        for index, identity in enumerate(selection["relationshipIds"])
    }
    eligible = {
        alias
        for alias, edge in expected.items()
        if edge["kind"] in ("request", "event")
        and edge.get("settings", {}).get("state") not in ("disabled", "other")
        and edge.get("settings", {}).get("weight") != 0
    }
    connections, primary = plan["connections"], plan["primary"]
    return (
        exact(
            plan["nodes"],
            {f"n{index + 1}" for index in range(len(selection["resourceIds"]))},
        )
        and isinstance(connections, list)
        and all(
            isinstance(edge, dict)
            and set(edge) == {"id", "caption", "journey"}
            and label(edge["caption"], 44)
            and label(edge["journey"], 32)
            for edge in connections
        )
        and exact([edge["id"] for edge in connections], set(expected))
        and isinstance(primary, list)
        and all(isinstance(alias, str) and alias in eligible for alias in primary)
        and len(primary) == len(set(primary))
        and bool(primary) == bool(eligible)
    )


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
        if not may_manage_scan(tenant_id, job.author_id, snapshot.scan.provider):
            _finish(tenant_id, job_id, _STATE.RUNNING, failure="connection-unavailable")
            return
        if content_digest(snapshot.payload) != snapshot.digest:
            _finish(tenant_id, job_id, _STATE.RUNNING, failure="invalid-evidence")
            return

    try:
        result, failure = _request_presentation(snapshot.payload, selection)
    except SoftTimeLimitExceeded:
        result, failure = None, "model-timeout"
    if result and not _matches_plan(result["plan"], snapshot.payload, selection):
        result, failure = None, "invalid-model-result"
    with rls_transaction(tenant_id):
        if result and not may_manage_scan(
            tenant_id, job.author_id, snapshot.scan.provider
        ):
            result, failure = None, "connection-unavailable"
        _finish(tenant_id, job_id, _STATE.RUNNING, failure=failure, result=result)
