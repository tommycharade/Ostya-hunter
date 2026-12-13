"""Short-lived reviews, immutable scope revisions and explicit retirement."""

import hashlib
import hmac
import json
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from api.models import DiscoveryGrant, DiscoverySource, fernet
from cryptography.fernet import InvalidToken
from data_discovery import inventory, lifecycle
from data_discovery.operations import controls
from data_discovery.permissions import template
from data_discovery.service import audit
from django.conf import settings
from django.utils import timezone
from rest_framework.exceptions import NotFound, ValidationError

INVALID = "This approval is no longer current. Review the source again."


def encode(document):
    return json.dumps(document, sort_keys=True, separators=(",", ":")).encode()


def fingerprint(terms):
    scope = {
        key: terms[key]
        for key in (
            "tenant",
            "account",
            "region",
            "kind",
            "name",
            "mode",
            "selector",
            "version",
        )
    }
    return hmac.digest(
        settings.SECRET_KEY.encode(), b"discovery-scope-v1:" + encode(scope), "sha256"
    ).hex()


def decision(terms):
    return hashlib.sha256(encode([terms, template(terms)])).hexdigest()


def current(tenant, providers, actor, fields):
    obj, info = inventory.select(tenant, providers, fields["asset"])
    rule = controls(tenant)
    processing = inventory.processing_account()
    if not processing:
        raise ValidationError(INVALID)
    binding = UUID(fields["binding"])
    return obj, {
        "schema": 1,
        "tenant": str(tenant),
        "actor": str(actor),
        "provider": str(obj.provider_id),
        "asset": str(obj.id),
        "arn": obj.uid,
        **{k: info[k] for k in ("account", "region", "name", "kind")},
        "retention": rule["retention_days"],
        "hold": rule["hold"],
        "processing": processing,
        "worker": f"arn:aws:iam::{processing}:role/OstyaDiscoveryWorker-{binding.hex}",
        "reader": "OstyaDiscoveryReader-" + binding.hex,
        **{
            k: fields[k]
            for k in (
                "mode",
                "selector",
                "version",
                "kms",
                "binding",
                "external",
                "expires",
                "revision",
            )
        },
    }


def prepare(tenant, providers, actor, fields):
    expires = timezone.now() + timedelta(minutes=15)
    _, terms = current(
        tenant,
        providers,
        actor,
        {
            **fields,
            "binding": str(uuid4()),
            "external": uuid4().hex,
            "revision": 1,
            "expires": expires.isoformat(),
        },
    )
    latest = (
        DiscoveryGrant.objects.filter(tenant_id=tenant, fingerprint=fingerprint(terms))
        .order_by("-revision")
        .first()
    )
    if latest:
        if latest.state != "revoked":
            raise ValidationError("This scope already has an outstanding approval.")
        terms["revision"] = latest.revision + 1
    return {
        "ticket": fernet.encrypt(encode({"review": terms})).decode(),
        "digest": decision(terms),
        "template": template(terms),
        **{
            k: terms[k]
            for k in (
                "expires",
                "name",
                "account",
                "region",
                "processing",
                "retention",
                "hold",
                "revision",
            )
        },
    }


def open_seal(value, purpose):
    try:
        return json.loads(fernet.decrypt(value))[purpose]
    except (InvalidToken, TypeError, KeyError, ValueError):
        raise ValidationError(INVALID) from None


def approve(tenant, providers, actor, fields):
    sealed = open_seal(fields["ticket"].encode(), "review")
    if (
        not fields["consent"]
        or sealed["tenant"] != str(tenant)
        or sealed["actor"] != str(actor)
        or datetime.fromisoformat(sealed["expires"]) <= timezone.now()
    ):
        raise ValidationError(INVALID)
    obj, terms = current(tenant, providers, actor, sealed)
    digest = decision(terms)
    if terms != sealed or not hmac.compare_digest(digest, fields["digest"]):
        raise ValidationError(INVALID)
    key = fingerprint(terms)
    latest = (
        DiscoveryGrant.objects.filter(tenant_id=tenant, fingerprint=key)
        .order_by("-revision")
        .first()
    )
    if latest and latest.state == "approved" and latest.digest == digest:
        return {"source": str(latest.source_id), "state": latest.state}
    if (latest and latest.state != "revoked") or terms["revision"] != (
        latest.revision + 1 if latest else 1
    ):
        raise ValidationError(INVALID)
    scope = {
        k: terms[k]
        for k in ("account", "region", "name", "kind", "processing", "revision")
    }
    scope.update(
        label="Awaiting runtime verification",
        selection={
            "prefix": "Folder",
            "version": "Pinned version",
            "logs": "Log group",
        }[terms["mode"]],
        customer="",
        definition="",
        digest="",
        managed=True,
    )
    source = DiscoverySource.objects.create(
        tenant_id=tenant,
        resource=obj,
        binding=terms["binding"],
        actor=actor,
        scope=scope,
        enabled=False,
        validated=False,
        grant_pending=True,
    )
    DiscoveryGrant.objects.create(
        id=terms["binding"],
        source=source,
        tenant_id=tenant,
        actor=actor,
        revision=terms["revision"],
        state="approved",
        fingerprint=key,
        digest=digest,
        sealed=fernet.encrypt(encode({"grant": terms})),
    )
    audit(source, actor, "SCOPE_APPROVED", revision=terms["revision"], digest=digest)
    return {"source": str(source.id), "state": "approved"}


def disconnect(tenant, sources, actor, pk):
    try:
        source = sources.get(pk=pk)
        grant = DiscoveryGrant.objects.get(
            tenant_id=tenant, source=source, state__in=["approved", "revoking"]
        )
    except (DiscoverySource.DoesNotExist, DiscoveryGrant.DoesNotExist):
        raise NotFound() from None
    if grant.state == "approved":
        lifecycle.disable(DiscoverySource.objects.filter(pk=pk, tenant_id=tenant))
        audit(source, actor, "DISCONNECT_REQUESTED", revision=grant.revision)
    return {"source": str(pk), "state": "revoking"}


def approval(source, actor):
    """Only the original approver may revisit the exact scope from a new session."""
    try:
        grant = DiscoveryGrant.objects.get(
            tenant_id=source.tenant_id, source=source, actor=actor, state="approved"
        )
    except DiscoveryGrant.DoesNotExist:
        raise NotFound() from None
    terms = open_seal(bytes(grant.sealed), "grant")
    if (
        terms["tenant"] != str(source.tenant_id)
        or terms["actor"] != str(actor)
        or terms["binding"] != str(source.binding)
        or terms["asset"] != str(source.resource_id)
        or terms["provider"] != str(source.resource.provider_id)
        or terms["account"] != source.resource.provider.uid
        or terms["arn"] != source.resource.uid
        or terms["region"] != source.resource.region
        or grant.digest != decision(terms)
    ):
        raise ValidationError(INVALID)
    return {"digest": grant.digest, "template": template(terms)}


def returned(source):
    from api.models import DiscoveryEvent

    return DiscoveryEvent.objects.filter(
        tenant_id=source.tenant_id,
        source=source,
        action="CONSOLE_RETURNED",
        detail__runtime=source.scope.get("runtime"),
    ).exists()


def handoff(source, actor, fields):
    """A reported stack output establishes intent only. A separate worker checks access."""
    from data_discovery.registry import current_runtime
    from rest_framework.exceptions import PermissionDenied

    if not source.scope.get("managed") or not current_runtime(source):
        raise PermissionDenied(INVALID)
    approved = approval(source, actor)
    grant = source.grant
    terms = open_seal(bytes(grant.sealed), "grant")
    identity = {
        "tenant": str(source.tenant_id),
        "source": str(source.pk),
        "actor": str(actor),
        "runtime": source.scope["runtime"],
        "decision": approved["digest"],
    }
    if "ticket" not in fields:
        if str(fields["runtime"]) != identity["runtime"]:
            raise ValidationError(INVALID)
        expires = (timezone.now() + timedelta(minutes=15)).isoformat()
        ticket = fernet.encrypt(
            encode({"console": {**identity, "expires": expires}})
        ).decode()
        audit(source, actor, "CONSOLE_OPENED", runtime=identity["runtime"])
        return {
            **approved,
            "source": str(source.pk),
            "runtime": identity["runtime"],
            "ticket": ticket,
            "expires": expires,
            "account": terms["account"],
            "region": terms["region"],
            "stack": "OstyaDiscoveryReader-" + grant.pk.hex,
        }
    proof = open_seal(fields["ticket"].encode(), "console")
    expires = proof.pop("expires")
    if proof != identity or datetime.fromisoformat(expires) <= timezone.now():
        raise ValidationError(INVALID)
    role = f"arn:aws:iam::{terms['account']}:role/{terms['reader']}"
    if fields["role"] != role:
        raise ValidationError(
            "Check the AWS account and the ContentRole output for this source."
        )
    if not returned(source):
        audit(
            source,
            actor,
            "CONSOLE_RETURNED",
            runtime=identity["runtime"],
            decision=approved["digest"],
        )
    return {
        "state": "returned",
        "source": str(source.pk),
        "runtime": identity["runtime"],
    }
