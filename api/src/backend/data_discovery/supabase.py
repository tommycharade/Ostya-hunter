"""Operator-bound, signed job exchange for isolated Supabase readers."""

import hashlib
import json
import re
from collections import Counter
from datetime import timedelta
from uuid import uuid4

from api.discovery_models import ACTIVE
from api.models import DiscoveryAttempt
from data_discovery.access import may_manage_scan
from data_discovery.contract import ENTITIES, integer, require
from data_discovery.detectors import worker_config
from data_discovery.service import PROFILE, assess, audit, current_profile
from django.utils import timezone

TARGET = ("project", "schema", "table", "columns")


def validate_binding(b):
    require(
        set(b) - {"project_name"}
        == {"kind", "tenant", "resource", "worker_key", *TARGET}
    )
    require(re.fullmatch("[a-z0-9]{20}", b["project"]))
    require(re.fullmatch("[a-zA-Z0-9 _.-]{1,48}", b.get("project_name", b["project"])))
    columns = b["columns"]
    require(
        isinstance(columns, list)
        and 1 <= len(columns) <= 16
        and len(set(columns)) == len(columns)
    )
    for name in [b["schema"], b["table"], *columns]:
        require(re.fullmatch("[a-zA-Z_][a-zA-Z_0-9]{0,62}", name))
    require(
        not b["schema"].startswith("pg_")
        and b["schema"] not in {"information_schema", "auth", "vault"}
    )


def scope(b, asset):
    require(
        str(asset.pk) == b["resource"]
        and str(asset.provider.tenant_id) == str(asset.tenant_id) == b["tenant"]
    )
    require(
        asset.provider.provider == "aws"
        or (asset.provider.provider == "vercel" and asset.service == "project")
    )
    target = {k: b[k] for k in TARGET}
    digest = hashlib.sha256(json.dumps(target, sort_keys=True).encode()).hexdigest()
    name = b["schema"] + "." + b["table"]
    return dict(
        kind="supabase",
        name=name,
        account=b.get("project_name", b["project"]),
        region="Supabase",
        processing="Read-only worker",
        label=name,
        customer="",
        selection=", ".join(b["columns"]),
        definition="Supabase Postgres",
        revision=1,
        digest=digest,
        **target,
    )


def summary(result, limits, columns, custom=()):
    # Reject unexpected keys at every level. Persist no arbitrary worker strings.
    require(set(result) == {"reason", "bytes", "selected", "columns"})
    reason = result["reason"]
    require(
        reason
        in {
            "END",
            "UNIT_LIMIT",
            "BYTE_LIMIT",
            "TIME_LIMIT",
            "MALFORMED",
            "MATCH_LIMIT",
            "OVERSIZE",
        }
    )
    rows = result["selected"]
    require(
        integer(rows, limits["units"]) and integer(result["bytes"], limits["bytes"])
    )
    require(
        result["bytes"] >= rows and (reason != "UNIT_LIMIT" or rows == limits["units"])
    )
    require(
        isinstance(result["columns"], dict) and set(result["columns"]) == set(columns)
    )
    matches = Counter()
    fields = 0
    for detail in result["columns"].values():
        require(set(detail) == {"inspected", "matched", "matches"})
        n = detail["inspected"]
        require(integer(n, rows) and integer(detail["matched"], n))
        counts = detail["matches"]
        require(isinstance(counts, dict) and counts.keys() <= (ENTITIES | set(custom)))
        require(
            all(integer(v, 500 * detail["matched"]) and v > 0 for v in counts.values())
        )
        require(detail["matched"] <= sum(counts.values()) <= 500 * detail["matched"])
        matches.update(counts)
        fields += n
    require(sum(matches.values()) <= 500 * rows and fields <= result["bytes"])
    return dict(
        **result,
        enumerated=reason == "END",
        matches=dict(matches),
        fields=fields,
        assessable=fields,
        outcomes={"FULL": rows},
        limitations=["Rows visible to the database reader only"],
    )


def close(run, attempt, state, report):
    run.finished = timezone.now()
    run.state = state
    run.summary = report
    run.coverage = "NONE"
    if run.intent == "validate" and state != "CANCELLED":
        run.source.validated = state == "COMPLETED"
        run.source.save(update_fields=["validated", "updated_at"])
    elif state == "COMPLETED" and report["fields"]:
        run.coverage = (
            "FULL"
            if report["enumerated"]
            and all(
                col["inspected"] == report["selected"]
                for col in report["columns"].values()
            )
            else "PARTIAL"
        )
    if attempt:
        attempt.state = "COMMITTED" if state == "COMPLETED" else state
        attempt.save()
    run.save()
    if state == "COMPLETED" and run.policy_id:
        assess(run)
    audit(run.source, run.actor, state, run, coverage=run.coverage)


def exchange(source, msg):
    """Called inside the binding's tenant transaction with the source locked."""
    require(msg["binding"] == str(source.binding) and msg["profile"] == PROFILE)
    require(msg["target"] == {k: source.scope[k] for k in TARGET})
    op = msg["op"]
    require(op in {"poll", "check", "submit"})
    now = timezone.now()
    source.controller_seen = now
    source.save(update_fields=["controller_seen"])
    run = (
        source.runs.select_for_update()
        .filter(tenant_id=source.tenant_id, state__in=ACTIVE)
        .first()
    )
    if not run:
        require(op == "poll")
        return {}
    attempt = run.attempts.filter(tenant_id=source.tenant_id).first()
    if op != "poll":
        require(
            attempt and str(attempt.id) == msg["attempt"] and str(run.pk) == msg["run"]
        )
    if (
        run.state == "CANCEL_REQUESTED"
        or not source.enabled
        or not may_manage_scan(
            source.tenant_id, run.actor, source.resource.provider, run.intent
        )
    ):
        close(
            run,
            attempt,
            "CANCELLED",
            {
                "reason": "ACCESS_REVOKED"
                if run.state != "CANCEL_REQUESTED"
                else "CANCELLED"
            },
        )
        return {"stop": True} if op == "check" else {}
    if (attempt and attempt.deadline <= now) or (
        not attempt and run.inserted_at + timedelta(minutes=10) < now
    ):
        close(run, attempt, "FAILED", {"reason": "TIME_LIMIT"})
        return {"stop": True} if op == "check" else {}
    probe = run.intent == "validate"
    if not probe:
        require(
            source.validated
            and run.policy_id
            and run.policy.source_id == source.pk
            and run.policy.tenant_id == source.tenant_id
            and current_profile(run.policy)
            and run.policy.settings["scope"] == source.scope
        )
    limits = (
        {}
        if probe
        else {k: run.policy.settings[k] for k in ("units", "bytes", "seconds")}
    )
    if op == "poll":
        if attempt:
            return {}
        require(run.state == "REQUESTED")
        custom = worker_config(run, msg)
        attempt = DiscoveryAttempt.objects.create(
            tenant_id=source.tenant_id,
            run=run,
            execution="supabase:" + str(uuid4()),
            state="RUNNING",
            deadline=now + timedelta(seconds=limits.get("seconds", 120)),
        )
        run.state = "RUNNING"
        run.save()
        audit(source, run.actor, "RUNNING", run)
        return {
            "run": str(run.pk),
            "attempt": str(attempt.pk),
            "intent": run.intent,
            **limits,
            **custom,
        }
    require(run.state == attempt.state == "RUNNING")
    if op == "check":
        return {}
    result = msg["result"]
    if result == {"reason": "READ_ERROR"}:
        close(run, attempt, "FAILED", result)
    elif probe:
        require(result == {"reason": "ACCESS_OK"})
        close(run, attempt, "COMPLETED", result)
    else:
        close(
            run,
            attempt,
            "COMPLETED",
            summary(
                result,
                limits,
                source.scope["columns"],
                run.policy.settings.get("detector_labels", {}),
            ),
        )
    return {}
