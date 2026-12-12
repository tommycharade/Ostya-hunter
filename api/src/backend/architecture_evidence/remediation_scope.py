"""Resolve the authorised customer source binding before scheduling a patch."""

import hashlib
import os
import re
from uuid import UUID

from api.db_utils import rls_transaction
from api.models import AgentJob, Finding

KEY = "remediation_engineer"
MODE = "patch_proposal"
PROFILE = "aws-cfn-s3-block-public-access-v1"
STALE_SOURCE_COMMIT = "stale-source-commit"
_MAX_SOURCE = 48 * 1024
_REPOSITORY = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
_REF = re.compile(r"refs/heads/[A-Za-z0-9_./-]{1,200}")
_COMMIT = re.compile(r"[0-9a-f]{40}")


class RemediationScopeError(ValueError):
    """The selected finding has no visible, frozen source binding."""

    def __init__(self, detail, *, code="not_found"):
        super().__init__(detail)
        self.code = code


def digest_bytes(value):
    return hashlib.sha256(value).hexdigest()


def source_binding(tenant_id, role, finding_id=None, *, providers=None):
    from api.models import AgentSource
    from architecture_evidence import agent_access as access

    if os.environ.get("OSTYA_REMEDIATION_ENABLED") != "true":
        return None
    if not access.grants(tenant_id, role, KEY) or not access.grants(
        tenant_id, role, access.THREAT
    ):
        return None
    query = AgentSource.objects.filter(
        tenant_id=tenant_id,
        provider__tenant_id=tenant_id,
        provider__connected=True,
        enabled=True,
        read_roles__contains=[str(role.pk)],
    )
    if providers is not None:
        query = query.filter(provider__in=providers)
    if finding_id is not None:
        try:
            query = query.filter(finding_id=UUID(str(finding_id)))
        except ValueError:
            return None
    selected = list(query.order_by("-inserted_at")[:2])
    if len(selected) != 1:
        return None
    row = selected[0]
    return {
        **row.binding,
        "binding_id": str(row.pk),
        "provider_id": str(row.provider_id),
    }


def resolve_binding(
    tenant_id, providers, binding, *, revision=None, finding_id=None, check_head=True
):
    if binding is None:
        raise RemediationScopeError("This finding is unavailable for a patch proposal.")
    scope = binding["scope"]
    review = (
        AgentJob.objects.select_related("revision__design__provider")
        .filter(
            pk=binding["review_id"],
            tenant_id=tenant_id,
            agent_key="architecture_threat_modeller",
            revision_id=scope["revision_id"],
            snapshot_id=scope["snapshot_id"],
            revision__design__provider__in=providers,
            revision__design__provider__connected=True,
            state__in=(AgentJob.State.SUCCEEDED, AgentJob.State.PARTIAL),
        )
        .first()
    )
    if (
        review is None
        or (
            binding.get("provider_id")
            and str(review.revision.design.provider_id) != binding["provider_id"]
        )
        or (revision and review.revision_id != revision.pk)
        or (finding_id and str(finding_id) != scope["finding_id"])
        or str(review.revision.design_id) != binding["design_id"]
        or review.revision_digest != review.revision.digest
        or review.snapshot_digest != review.revision.design.source_digest
    ):
        raise RemediationScopeError("The saved source mapping is unavailable.")
    cited = any(
        ref.get("kind") == "finding" and ref.get("id") == scope["finding_id"]
        for threat in (review.result or {}).get("threats", [])
        for ref in threat.get("evidence", [])
    )
    if (
        not cited
        or not Finding.objects.filter(
            pk=scope["finding_id"],
            tenant_id=tenant_id,
            scan_id=review.revision.design.source_scan_id,
            check_id=scope["check_id"],
            status=scope["finding_state"],
            resources__uid=scope["resource_arn"],
        ).exists()
    ):
        raise RemediationScopeError(
            "The pinned finding no longer matches the source binding."
        )
    if check_head:
        from architecture_evidence.repository_access import current

        if not binding.get("binding_id"):
            raise RemediationScopeError("The saved source mapping is unavailable.")
        current(tenant_id, binding["binding_id"])
    return review


def binding_still_authorised(job):
    from architecture_evidence import agent_access as access
    from architecture_evidence.authorization import may_manage_scan
    from rest_framework.exceptions import PermissionDenied

    if not access.worker_allowed(job):
        return False
    with rls_transaction(str(job.tenant_id)):
        try:
            role = access.actor_role(job.tenant_id, job.author_id)
        except PermissionDenied:
            return False
        binding = source_binding(job.tenant_id, role, job.source_refs.get("finding_id"))
        return bool(
            binding
            and binding["binding_id"] == job.source_refs.get("binding_id")
            and binding["scope"] == job.projection.get("scope")
            and binding["review_id"] == job.source_refs.get("review_id")
            and binding["source_ref"] == job.projection.get("source_ref")
            and binding["provider_id"] == str(job.revision.design.provider_id)
            and may_manage_scan(
                str(job.tenant_id), job.author_id, job.revision.design.provider
            )
        )
