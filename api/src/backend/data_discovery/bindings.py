"""Operator-approved bindings. A provider credential is never used for discovery."""

import hmac
import json
import os
import re
from pathlib import Path
from uuid import UUID

from api.models import DiscoverySource, Resource


def bindings():
    path = os.environ.get("DISCOVERY_BINDINGS_FILE")
    if not path:
        return {}
    config = json.loads(Path(path).read_text())
    return validate_bindings(config)


def validate_bindings(config):
    seen = set()
    for uid, b in config.items():
        UUID(uid)
        for key in ("tenant", "resource"):
            UUID(b[key])
        if b.get("kind") == "supabase":
            from data_discovery.supabase import validate_binding

            validate_binding(b)
            if len(b["worker_key"]) < 32 or b["worker_key"] in seen:
                raise ValueError("Use unique connection keys")
            seen.add(b["worker_key"])
            continue
        for key in (
            "worker_key",
            "schedule_key",
            "locator_key",
            "external",
            "machine",
            "schedule",
            "cluster",
            "definition",
        ):
            value = b[key]
            if len(value) < (16 if key == "external" else 32) or value in seen:
                raise ValueError("Use unique connection keys")
            seen.add(value)
        region = b["region"]
        account = b["account"]
        platform = b["processing"]
        if not (
            re.fullmatch(r"[a-z]{2}-[a-z]+-[0-9]", region)
            and b["cluster"].startswith(f"arn:aws:ecs:{region}:{platform}:cluster/")
            and re.fullmatch(r"[0-9]{12}", account)
            and re.fullmatch(r"[0-9]{12}", platform)
            and re.fullmatch(
                "arn:aws:iam::" + account + r":role/[A-Za-z0-9+=,.@_/-]+", b["role"]
            )
            and re.fullmatch(r"[\w+=,.@:/-]{16,200}", b["external"])
            and re.fullmatch(
                "arn:aws:states:" + region + ":" + platform + r":stateMachine:[\w-]+",
                b["machine"],
            )
            and b["schedule"].startswith(
                f"arn:aws:scheduler:{region}:{platform}:schedule/"
            )
            and b["definition"].startswith(
                f"arn:aws:ecs:{region}:{platform}:task-definition/"
            )
            and re.fullmatch("sha256:[0-9a-f]{64}", b["digest"])
            and b["kind"] in ("s3", "logs")
            and not any(c in b.get("prefix", "") for c in "*?$")
            and re.fullmatch(r"(?:[A-Z]{2,10})?", b.get("customer", ""))
        ):
            raise ValueError("Invalid discovery binding")
    return config


def approved_scope(b, asset):
    if b["kind"] == "supabase":
        from data_discovery.supabase import scope

        return scope(b, asset)
    expected = (
        "arn:aws:s3:::" + b["name"]
        if b["kind"] == "s3"
        else f"arn:aws:logs:{b['region']}:{b['account']}:log-group:{b['name']}"
    )
    if not (
        str(asset.provider.provider) == "aws"
        and asset.provider.uid == b["account"]
        and str(asset.provider.tenant_id) == b["tenant"]
        and str(asset.tenant_id) == b["tenant"]
        and str(asset.id) == b["resource"]
        and asset.region == b["region"]
        and asset.partition in ("aws", None, "")
        and asset.service
        in (("logs", "cloudwatch") if b["kind"] == "logs" else ("s3",))
        and asset.uid.removesuffix(":*") == expected
    ):
        raise ValueError("Inventory does not match approved source")
    authority = {
        k: b.get(k)
        for k in (
            "resource",
            "tenant",
            "role",
            "external",
            "prefix",
            "version",
            "machine",
            "schedule",
            "cluster",
        )
    }
    fingerprint = hmac.digest(
        b["locator_key"].encode(),
        json.dumps(authority, sort_keys=True).encode(),
        "sha256",
    ).hex()
    return {
        **(
            {
                "managed": True,
                "runtime": b["runtime"],
                "signer": b["signer"],
                **({"timer": True} if b.get("timer") else {}),
            }
            if b.get("runtime")
            else {}
        ),
        "authority": fingerprint,
        "kind": b["kind"],
        "account": b["account"],
        "region": b["region"],
        "processing": b["processing"],
        "name": b["name"],
        "label": b["label"],
        "customer": b.get("customer", ""),
        "selection": "Pinned version" if b.get("version") else "Current",
        "digest": b["digest"],
        "definition": b["definition"],
        "revision": b["revision"],
    }


def register(uid, b):
    from architecture_evidence.agent_access import policy_for

    policy = policy_for(b["tenant"], lock=True)
    if (
        not policy
        or policy.lifecycle != "active"
        or policy.discovery.get("enabled") is not True
    ):
        raise ValueError("Discovery is disabled")
    asset = Resource.objects.select_related("provider").get(
        pk=b["resource"], tenant_id=b["tenant"], provider__connected=True
    )
    scope = approved_scope(b, asset)
    source, _ = DiscoverySource.objects.get_or_create(
        binding=uid,
        tenant_id=b["tenant"],
        defaults={"scope": scope, "resource": asset, "grant_pending": True},
    )
    if not source.enabled or source.scope != scope or source.resource_id != asset.id:
        raise ValueError("Register changes under a new binding ID")
    return source
