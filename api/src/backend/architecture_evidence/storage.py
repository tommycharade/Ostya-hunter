"""Publish a version only if its source still resolves in the tenant."""

from api.db_utils import rls_transaction
from api.models import ArchitectureSnapshot, Scan, StateChoices
from architecture_evidence.contract import (
    EvidenceContractError,
    canonical_bytes,
    content_digest,
    validate_snapshot,
)

_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024


def publish_snapshot(tenant_id, scan_id, payload):
    validate_snapshot(payload)
    if len(canonical_bytes(payload)) > _MAX_PAYLOAD_BYTES:
        raise EvidenceContractError(
            "Architecture evidence exceeds the snapshot size limit"
        )
    source = payload["source"]
    with rls_transaction(tenant_id):
        scan = (
            Scan.objects.select_related("provider")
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
            scan.provider.uid,
        ):
            raise EvidenceContractError(
                "Snapshot is outside the completed scan's scope"
            )
        snapshot, _ = ArchitectureSnapshot.objects.get_or_create(
            tenant_id=tenant_id,
            scan_id=scan_id,
            digest=content_digest(payload),
            defaults={"payload": payload},
        )
        return snapshot
