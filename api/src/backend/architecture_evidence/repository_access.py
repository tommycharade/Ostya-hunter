"""GitHub App broker for a single approved immutable CloudFormation source."""

import base64
import hashlib
import json
import os
import re
import time
from pathlib import Path
from urllib.parse import quote
from uuid import UUID

import jwt
import requests
from api.db_utils import rls_transaction
from api.models import AgentSource, Provider, Role
from architecture_evidence import agent_access as access
from architecture_evidence.remediation_scope import (
    _COMMIT,
    _MAX_SOURCE,
    _REF,
    _REPOSITORY,
    KEY,
    STALE_SOURCE_COMMIT,
    RemediationScopeError,
    resolve_binding,
)

UNAVAILABLE = "The registered repository could not be verified."


def app_jwt():
    now = int(time.time())
    return jwt.encode(
        {"iat": now - 60, "exp": now + 480, "iss": os.environ["OSTYA_GITHUB_APP_ID"]},
        Path(os.environ["OSTYA_GITHUB_APP_KEY_FILE"]).read_bytes(),
        algorithm="RS256",
    )


def github(path, token, payload=None):
    # No redirects, ambient credentials, caller URLs, repository scripts or log bodies.
    with requests.Session() as session:
        session.trust_env = False
        with session.request(
            "POST" if payload else "GET",
            "https://api.github.com" + path,
            headers={
                "Authorization": "Bearer " + token,
                "Accept": "application/vnd.github+json",
            },
            json=payload,
            allow_redirects=False,
            stream=True,
            timeout=(3, 7),
        ) as response:
            if response.status_code not in (200, 201):
                raise RemediationScopeError(UNAVAILABLE)
            value = response.raw.read(128 * 1024 + 1, decode_content=True)
            if len(value) > 128 * 1024:
                raise RemediationScopeError(UNAVAILABLE)
            return json.loads(value)


def snapshot(source, *, head_only=False):
    try:
        scope = source.binding["scope"]
        repo = scope["repository"]
        ref = source.binding["source_ref"]
        path = scope["template_path"]
        approved = scope["base_commit"]
        if (
            not _REPOSITORY.fullmatch(repo)
            or not _REF.fullmatch(ref)
            or not _COMMIT.fullmatch(approved)
            or not re.fullmatch(r"[a-zA-Z0-9_.\-/]{1,250}\.json", path)
            or any(
                part in {"", ".", ".."}
                for name in (repo, ref, path)
                for part in name.split("/")
            )
            or not (int(source.installation_id) > 0 and int(source.repository_id) > 0)
        ):
            raise RemediationScopeError(UNAVAILABLE)
        grant = github(
            f"/app/installations/{int(source.installation_id)}/access_tokens",
            app_jwt(),
            {
                "repository_ids": [int(source.repository_id)],
                "permissions": {"contents": "read"},
            },
        )
        repos = grant["repositories"]
        permissions = grant["permissions"]
        if (
            len(repos) != 1
            or repos[0]["id"] != source.repository_id
            or repos[0]["full_name"] != repo
            or permissions.get("contents") != "read"
            or set(permissions) - {"contents", "metadata"}
            or any(value != "read" for value in permissions.values())
        ):
            raise RemediationScopeError(UNAVAILABLE)
        token = grant["token"]
        head = github(f"/repos/{repo}/git/ref/{quote(ref[5:])}", token)
        if head["object"]["sha"] != approved:
            raise RemediationScopeError(
                "The registered Git branch has moved. Approve a new source snapshot.",
                code=STALE_SOURCE_COMMIT,
            )
        if head_only:
            return None
        data = github(f"/repos/{repo}/contents/{quote(path)}?ref={approved}", token)
        if (
            data["type"] != "file"
            or data["encoding"] != "base64"
            or data.get("submodule_git_url")
        ):
            raise RemediationScopeError(UNAVAILABLE)
        raw = base64.b64decode("".join(data["content"].split()), validate=True)
        if len(raw) > _MAX_SOURCE or not isinstance(json.loads(raw), dict):
            raise RemediationScopeError(UNAVAILABLE)
        return raw.decode()
    except RemediationScopeError:
        raise
    except (
        requests.RequestException,
        OSError,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        IndexError,
        jwt.PyJWTError,
    ):
        raise RemediationScopeError(UNAVAILABLE) from None


def current(tenant, binding_id):
    with rls_transaction(str(tenant)):
        source = AgentSource.objects.filter(
            pk=binding_id,
            tenant_id=tenant,
            enabled=True,
            provider__tenant_id=tenant,
            provider__connected=True,
        ).first()
    if not source:
        raise RemediationScopeError(UNAVAILABLE)
    snapshot(source, head_only=True)


def register(tenant, document):
    """Trusted operator after independent confirmation of installation ownership."""
    if set(document) != {
        "tenant_id",
        "provider_id",
        "read_roles",
        "installation_id",
        "repository_id",
        "review_id",
        "design_id",
        "scope",
        "source_ref",
    } or document["tenant_id"] != str(tenant):
        raise RemediationScopeError(UNAVAILABLE)
    binding = {
        k: document[k] for k in ("review_id", "design_id", "scope", "source_ref")
    }
    scope = binding["scope"]
    if (
        set(scope)
        != {
            "revision_id",
            "snapshot_id",
            "finding_id",
            "finding_state",
            "check_id",
            "resource_arn",
            "template_path",
            "repository",
            "base_commit",
            "logical_id",
            "access_intent",
            "source_sha256",
        }
        or scope["access_intent"] != "private"
        or scope["finding_state"] != "FAIL"
    ):
        raise RemediationScopeError(UNAVAILABLE)
    roles = sorted({str(UUID(value)) for value in document["read_roles"]})
    provider_id = UUID(document["provider_id"])
    source = AgentSource(
        tenant_id=tenant,
        provider_id=provider_id,
        read_roles=roles,
        finding_id=UUID(scope["finding_id"]),
        installation_id=int(document["installation_id"]),
        repository_id=int(document["repository_id"]),
        binding=binding,
    )
    with rls_transaction(str(tenant)):
        if (
            not roles
            or Role.objects.filter(tenant_id=tenant, pk__in=roles).count() != len(roles)
            or not Provider.objects.filter(
                pk=provider_id, tenant_id=tenant, connected=True, provider="aws"
            ).exists()
        ):
            raise RemediationScopeError(UNAVAILABLE)
    raw = snapshot(source)
    if hashlib.sha256(raw.encode()).hexdigest() != scope["source_sha256"]:
        raise RemediationScopeError("The approved source digest has changed.")
    with rls_transaction(str(tenant)):
        policy = access.policy_for(tenant, lock=True)
        if (
            not policy
            or policy.lifecycle != "active"
            or not set(roles).issubset(policy.rules.get(KEY, {}).get("read_roles", []))
        ):
            raise RemediationScopeError(UNAVAILABLE)
        # Resolve the cited review and underlying finding before admitting the snapshot.
        resolve_binding(
            tenant,
            Provider.objects.filter(pk=provider_id, tenant_id=tenant),
            {**binding, "source": raw},
            check_head=False,
        )
        AgentSource.objects.filter(
            tenant_id=tenant, finding_id=source.finding_id
        ).delete()
        source.binding = {**binding, "source": raw}
        source.save(force_insert=True)
        access.record(tenant, None, KEY, "source_registered", source.pk)
        return source.pk


def revoke(tenant, binding_id):
    with rls_transaction(str(tenant)):
        if not AgentSource.objects.filter(
            tenant_id=tenant, pk=binding_id, enabled=True
        ).update(enabled=False, binding={}):
            raise RemediationScopeError(UNAVAILABLE)
        access.record(tenant, None, KEY, "source_revoked", binding_id)
