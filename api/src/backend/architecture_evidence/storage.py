"""Publish a version only if its source still resolves in the tenant."""

import logging
from datetime import UTC, datetime

from api.db_utils import rls_transaction
from api.models import ArchitectureSnapshot, Scan, StateChoices
from architecture_evidence.assessments import attach_assessments
from architecture_evidence.cartography_network import (
    merge_graph_placement,
    read_staged_network,
)
from architecture_evidence.contract import (
    EvidenceContractError,
    canonical_bytes,
    content_digest,
    validate_snapshot,
)
from architecture_evidence.workload_index import index_snapshot
from django.db import DatabaseError, transaction
from neo4j.exceptions import DriverError, Neo4jError

_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024


def publish_snapshot(tenant_id, scan_id, payload, *, include_assessments=False):
    validate_snapshot(payload)
    source = payload["source"]
    with rls_transaction(tenant_id):
        scan = (
            Scan.objects.select_related("provider")
            .select_for_update(of=("self",))
            .filter(pk=scan_id, tenant_id=tenant_id, state=StateChoices.COMPLETED)
            .first()
        )
        if not scan or (
            source["scanId"],
            source["connectionId"],
            source["cloud"],
            source["accountId"],
        ) != (
            str(scan.pk),
            str(scan.provider_id),
            scan.provider.provider,
            scan.provider.uid.lower()
            if source["cloud"] == "azure"
            else scan.provider.uid,
        ):
            raise EvidenceContractError(
                "Snapshot is outside the completed scan's scope"
            )
        if include_assessments and "assessments" not in payload:
            try:
                with transaction.atomic():
                    assessed = attach_assessments(payload, scan)
                    validate_snapshot(assessed)
                if len(canonical_bytes(assessed)) <= _MAX_PAYLOAD_BYTES:
                    payload = assessed
            except (DatabaseError, EvidenceContractError):
                payload = {**payload, "assessmentCoverage": "partial"}
        if len(canonical_bytes(payload)) > _MAX_PAYLOAD_BYTES:
            raise EvidenceContractError(
                "Architecture evidence exceeds the snapshot size limit"
            )
        snapshot, created = ArchitectureSnapshot.objects.get_or_create(
            tenant_id=tenant_id,
            scan_id=scan_id,
            digest=content_digest(payload),
            defaults={"payload": payload},
        )
        if created:
            try:
                with transaction.atomic():
                    index_snapshot(snapshot, capture_tags=True)
            except DatabaseError:
                logging.getLogger(__name__).warning(
                    "Workload index unavailable for snapshot %s", snapshot.pk
                )
        return snapshot


def _latest_for_graph(tenant_id, scan_id, provider_id):
    prior = (
        ArchitectureSnapshot.objects.filter(
            tenant_id=tenant_id,
            scan_id=scan_id,
            scan__provider_id=provider_id,
        )
        .order_by("-inserted_at", "-id")
        .first()
    )
    if prior is None or prior.payload["source"]["mode"] != "full":
        return None
    if content_digest(prior.payload) != prior.digest:
        raise EvidenceContractError(
            "Stored Architecture evidence digest does not match"
        )
    return prior


def publish_cartography_network(
    tenant_id, scan_id, provider_id, graph_id, session, *, failed
):
    with rls_transaction(tenant_id):
        prior = _latest_for_graph(tenant_id, scan_id, provider_id)
    if prior is None:
        return None

    source = prior.payload["source"]
    try:
        rows = (
            []
            if failed
            else read_staged_network(session, source["accountId"], source["regions"])
        )
    except (DriverError, Neo4jError):
        failed = True
        rows = []
    observed_at = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    with rls_transaction(tenant_id):
        scan = (
            Scan.objects.select_for_update()
            .filter(
                pk=scan_id,
                tenant_id=tenant_id,
                provider_id=provider_id,
                state=StateChoices.COMPLETED,
            )
            .first()
        )
        if scan is None:
            return None
        latest = _latest_for_graph(tenant_id, scan_id, provider_id)
        if latest is None or latest.payload["source"] != source:
            return None
        updated = merge_graph_placement(
            latest.payload, str(graph_id), rows, observed_at, failed=failed
        )
        if updated is latest.payload:
            return latest
        return publish_snapshot(tenant_id, scan_id, updated)
