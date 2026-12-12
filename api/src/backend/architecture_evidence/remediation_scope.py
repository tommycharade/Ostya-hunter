"""Resolve the authorised synthetic source binding before scheduling a patch."""

import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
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


def require_current_source(scope, ref):
    """Read the registered branch from its source of truth without fetching code."""
    repository = scope["repository"]
    approved = scope["base_commit"]
    unavailable = "The registered Git branch could not be verified."
    if (
        not all(isinstance(value, str) for value in (ref, repository, approved))
        or not _REF.fullmatch(ref)
        or not _REPOSITORY.fullmatch(repository)
        or any(part in {".", ".."} for part in repository.split("/"))
        or not _COMMIT.fullmatch(approved)
    ):
        raise RemediationScopeError(unavailable)

    directory = os.getenv("OSTYA_REMEDIATION_GIT_DIRECTORY")
    if directory:
        # Only the operator can register an authoritative local pilot repository.
        if not Path(directory).is_absolute():
            raise RemediationScopeError(unavailable)
        protocol, remote = "file", directory
    else:
        protocol, remote = "https", f"https://github.com/{repository}.git"
    try:
        result = subprocess.run(
            [
                "git",
                "-c",
                "protocol.allow=never",
                "-c",
                f"protocol.{protocol}.allow=always",
                "-c",
                "http.followRedirects=false",
                "ls-remote",
                "--exit-code",
                "--refs",
                "--",
                remote,
                ref,
            ],
            cwd="/",
            env={
                "PATH": "/usr/bin:/bin",
                "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_CONFIG_GLOBAL": os.devnull,
                "GIT_TERMINAL_PROMPT": "0",
            },
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            encoding="utf-8",
            errors="replace",
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        raise RemediationScopeError(unavailable) from None
    head, _, returned_ref = result.stdout.rstrip("\n").partition("\t")
    if result.returncode or returned_ref != ref or not _COMMIT.fullmatch(head):
        raise RemediationScopeError(unavailable)
    if head != approved:
        raise RemediationScopeError(
            "The registered Git branch has moved. Approve a new source snapshot.",
            code=STALE_SOURCE_COMMIT,
        )


def source_binding(tenant_id):
    path = os.environ.get("OSTYA_REMEDIATION_SCOPE_FILE")
    if os.environ.get("OSTYA_REMEDIATION_ENABLED") != "true" or not path:
        return None
    try:
        with Path(path).open("rb") as handle:
            raw = handle.read(2 * _MAX_SOURCE + 1)
        if len(raw) > 2 * _MAX_SOURCE:
            return None
        data = json.loads(raw)
        if not isinstance(data, dict) or set(data) != {
            "tenant_id",
            "review_id",
            "design_id",
            "scope",
            "source",
            "source_ref",
        }:
            return None
        if str(tenant_id) != data["tenant_id"]:
            return None
        source = data["source"].encode("utf-8")
        scope = data["scope"]
        for value in (
            data["tenant_id"],
            data["review_id"],
            data["design_id"],
            scope["revision_id"],
            scope["snapshot_id"],
            scope["finding_id"],
        ):
            UUID(value)
        if (
            not {
                "finding_state",
                "check_id",
                "resource_arn",
                "template_path",
                "repository",
                "base_commit",
                "logical_id",
            }
            <= scope.keys()
        ):
            return None
        if (
            not _REF.fullmatch(data["source_ref"])
            or scope["source_sha256"] != digest_bytes(source)
            or len(source) > _MAX_SOURCE
            or scope["access_intent"] != "private"
        ):
            return None
        return data
    except (ValueError, TypeError, OSError, KeyError, AttributeError):
        return None


def resolve_binding(tenant_id, providers, binding, *, revision=None, finding_id=None):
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
    require_current_source(scope, binding["source_ref"])
    return review


def binding_still_authorised(job):
    from architecture_evidence.authorization import may_manage_scan

    binding = source_binding(job.tenant_id)
    if (
        binding is None
        or binding["scope"] != job.projection.get("scope")
        or binding["review_id"] != job.source_refs.get("review_id")
        or binding["source_ref"] != job.projection.get("source_ref")
    ):
        return False
    with rls_transaction(str(job.tenant_id)):
        return may_manage_scan(
            str(job.tenant_id), job.author_id, job.revision.design.provider
        )
