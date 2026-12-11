"""Persist editable work separately from the immutable source scan."""

from copy import deepcopy

from api.db_utils import rls_transaction
from api.models import (
    ArchitectureDesign,
    ArchitectureDesignRevision,
    ArchitectureSnapshot,
    ArchitectureViewJob,
    Scan,
)
from architecture_evidence.contract import (
    EvidenceContractError,
    canonical_bytes,
    content_digest,
)
from architecture_evidence.design_graph import (
    initial_design_graph,
    revise_design_metadata,
)
from architecture_evidence.generation import freeze_evidence_selection
from architecture_evidence.profiles import resolve_profile, review_profile
from django.utils import timezone


class DesignRevisionConflict(Exception):
    """The requested base is no longer the current revision."""


def _save(tenant_id, design, author, number, payload):
    if len(canonical_bytes(payload)) > 1024 * 1024:
        raise EvidenceContractError("The design revision exceeds the size limit.")
    revision = ArchitectureDesignRevision.objects.create(
        tenant_id=tenant_id,
        design=design,
        author_id=author,
        number=number,
        payload=payload,
        digest=content_digest(payload),
    )
    ArchitectureDesign.objects.filter(tenant_id=tenant_id, pk=design.pk).update(
        updated_at=revision.inserted_at
    )
    design.updated_at = revision.inserted_at
    return revision


def create_design(
    tenant_id,
    scan_id,
    author,
    *,
    snapshot_id,
    source_view_id=None,
    resource_ids,
    relationship_ids,
    name,
    goal,
    profile_choice="default",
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
        snapshot = ArchitectureSnapshot.objects.filter(
            tenant_id=tenant_id,
            scan_id=scan_id,
            pk=snapshot_id,
        ).first()
        if scan is None or snapshot is None:
            raise EvidenceContractError("The source scan is unavailable.")
        selection = freeze_evidence_selection(snapshot, resource_ids, relationship_ids)
        if source_view_id is not None:
            ready = ArchitectureViewJob.objects.filter(
                tenant_id=tenant_id,
                snapshot_id=snapshot.pk,
                pk=source_view_id,
                state=ArchitectureViewJob.State.READY,
            ).first()
            if ready is None or ready.selection != selection:
                raise EvidenceContractError(
                    "The saved view has a different evidence selection."
                )
        view = source_view_id or snapshot.pk
        digest = content_digest(
            [
                str(snapshot.pk),
                snapshot.digest,
                str(view),
                selection,
                name,
                goal,
                profile_choice,
            ]
        )
        design, created = ArchitectureDesign.objects.get_or_create(
            tenant_id=tenant_id,
            creation_key=digest,
            defaults={
                "provider_id": scan.provider_id,
                "source_scan_id": scan.pk,
                "source_snapshot_id": snapshot.pk,
                "source_view_id": view,
                "source_digest": snapshot.digest,
            },
        )
        if created:
            graph = initial_design_graph(snapshot.pk, snapshot.payload, selection)
            profile = resolve_profile(tenant_id, graph["cloud"], profile_choice)
            payload = {
                "name": name,
                "goal": goal,
                "graph": graph,
                "profile": profile,
                "profileChoice": profile_choice,
                "profileReview": review_profile(graph, profile),
                "messages": [],
            }
            _save(tenant_id, design, author, 1, payload)
        return design


def revise_design(
    tenant_id,
    design_id,
    author,
    *,
    base_revision,
    request,
    changes,
    profile_choice=None,
):
    with rls_transaction(tenant_id):
        design = (
            ArchitectureDesign.objects.select_for_update()
            .filter(
                tenant_id=tenant_id,
                pk=design_id,
            )
            .first()
        )
        if design is None:
            raise EvidenceContractError("Design is unavailable.")
        history = ArchitectureDesignRevision.objects.filter(
            tenant_id=tenant_id, design=design
        )
        current = history.order_by("-number").first()
        if current is None or current.pk != base_revision:
            raise DesignRevisionConflict(
                "Open the current revision before saving an edit."
            )
        if content_digest(current.payload) != current.digest:
            raise EvidenceContractError("The base revision could not be verified.")
        graph = revise_design_metadata(
            current.payload["graph"],
            changes,
            author,
            timezone.now().isoformat().replace("+00:00", "Z"),
        )
        payload = deepcopy(current.payload)
        payload["graph"] = graph
        choice = profile_choice or payload.get("profileChoice", "default")
        profile = resolve_profile(tenant_id, graph["cloud"], choice)
        payload["profile"] = profile
        payload["profileChoice"] = choice
        payload["profileReview"] = review_profile(graph, profile)
        payload["messages"].append(
            {"role": "user", "text": request, "authorId": str(author)}
        )
        return _save(tenant_id, design, author, current.number + 1, payload)
