"""Reconcile durable observations into the existing recipient outbox. No cloud writes."""

import hashlib
import time
from collections import Counter
from datetime import UTC, datetime, timedelta

from api import alert_ownership, alerting
from api.db_utils import rls_transaction
from api.models import (
    AlertEvaluation,
    AlertNotice,
    AlertRule,
    MonitorObservation,
    RealtimeConnection,
)
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from . import journey, service

SOURCES = ("scan", "realtime", "either")


def entitled(c):
    return (
        c.policy.get("entitled") is True
        and c.provider.connected
        and c.provider.uid == c.account
        and c.provider.provider == "aws"
        and c.provider.tenant_id == c.tenant_id
        and bool(c.inventory.get("regions"))
    )


def ready(c):
    return (
        entitled(c)
        and c.policy.get("mode", "monitor") == "monitor"
        and service.report(c, int(time.time()))["state"] == "Ready"
    )


def validate(tenant, source, allowed, condition):
    if source not in SOURCES:
        raise ValidationError("Choose Scan, Realtime or Either.")
    if source == "scan":
        return
    selected = set(condition["filter"].get("provider_id", []))
    if not selected <= set(allowed):
        raise ValidationError("Provider outside your access.")
    rows = RealtimeConnection.objects.filter(
        tenant_id=tenant,
        provider_id__in=selected or allowed,
        provider__tenant_id=tenant,
    ).select_related("provider")
    ids = {str(c.provider_id) for c in rows if entitled(c)}
    if not ids or selected - ids:
        raise ValidationError(
            "Realtime requires an entitled AWS account. Check coverage in Realtime."
        )
    if set(condition["filter"].get("provider_type", ["aws"])) != {"aws"}:
        raise ValidationError("Realtime is available for AWS only.")


def matches(fields, row):
    issue = row.issue
    meta = row.details
    values = {
        "provider_id": [str(issue.connection.provider_id)],
        "provider_type": ["aws"],
        "resource_uid": [issue.target],
        "resource_regions": [issue.region],
        "check_id": [issue.control],
        "resource_services": [meta.get("service")],
        "severity": [meta["severity"]],
        "categories": meta.get("categories", []),
        "delta": [meta.get("delta")],
        "resource_types": [meta.get("type")],
        "resource_groups": [meta.get("group")],
    }
    return all(
        set(terms).intersection(values.get(name, [])) for name, terms in fields.items()
    )


def eligible(row, now):
    issue = row.issue
    c = issue.connection
    if (
        row.tenant_id != issue.tenant_id
        or issue.tenant_id != c.tenant_id
        or not entitled(c)
        or row.policy != service.generation(c)
    ):
        return "policy_changed"
    if (
        row.status != "FAIL"
        or row.decision not in ("opened", "confirmed", "repeated")
        or not row.details.get("complete")
    ):
        return "ineligible"
    if not issue.opened or row.occurrence != issue.occurrence:
        return "recovered"
    if issue.recheck or journey.current_mute(issue, now):
        return "muted_or_recheck"
    if issue.mutes.filter(
        tenant_id=row.tenant_id, inserted_at__gte=row.inserted_at
    ).exists():
        return "muted_history"
    if c.policy.get("mode", "monitor") != "monitor":
        return "observe_only"
    if not ready(c):
        return "coverage_pending"
    return ""


def counts(rows):
    severities = Counter(row.details["severity"] for row in rows)
    return {
        "finding_count_total": len(rows),
        "counts_by_severity": dict(severities),
        "top_severity": next(
            (
                s
                for s in ("critical", "high", "medium", "low", "informational")
                if s in severities
            ),
            None,
        ),
    }


def recipients(rule):
    auth = alert_ownership.grant(rule)
    if not auth:
        return
    providers, owners = auth
    for uid, email in {**dict.fromkeys(owners), **rule.recipients}.items():
        member = alerting.access(rule.tenant_id, uid)
        if not member or email and member[0].email.lower() != email:
            continue
        yield uid, email, providers & member[1]


def send_to_outbox(rule, key, rows):
    t = rule.tenant_id
    evaluation, created = AlertEvaluation.objects.get_or_create(
        tenant_id=t,
        rule=rule,
        event=key,
        defaults={"snapshot": alert_ownership.snapshot(rule)},
    )
    if not created:
        return 0
    total = 0
    for uid, email, allowed in recipients(rule):
        selected = [r for r in rows if str(r.issue.connection.provider_id) in allowed]
        distinct = {r.issue_id: r for r in selected}
        if not distinct:
            continue
        summary = {
            **counts(distinct.values()),
            "sources": sorted({r.source for r in selected}),
            "reason": "New matching occurrence"
            if key.startswith("issue/")
            else "Daily distinct issues",
            "observations": [str(r.pk) for r in selected],
        }
        AlertNotice.objects.create(
            tenant_id=t,
            evaluation=evaluation,
            recipient=uid,
            title=rule.name,
            summary=summary,
            providers=sorted({str(r.issue.connection.provider_id) for r in selected}),
            email_status="queued" if email else "in_app_only",
        )
        total += 1
    return total


def since(rule, row):
    return (
        min(row.observed, row.inserted_at) >= rule.effective_since
        and row.details.get("occurred", row.observed.timestamp())
        >= int(rule.effective_since.timestamp())
        and (rule.source == "either" or rule.source == row.source)
        and matches(rule.condition["filter"], row)
    )


def observations(t):
    return MonitorObservation.objects.filter(
        tenant_id=t,
        issue__tenant_id=t,
        issue__connection__tenant_id=t,
        issue__connection__provider__tenant_id=t,
    ).select_related("issue__connection__provider")


def drain(t, limit=200):
    count = 0
    for _ in range(limit):
        with rls_transaction(str(t)):
            row = (
                observations(t)
                .select_for_update(of=("self", "issue"), skip_locked=True)
                .filter(routed_at=None)
                .order_by("inserted_at", "pk")
                .first()
            )
            if not row:
                break
            now = timezone.now()
            reason = eligible(row, now)
            decisions = []
            if not reason:
                rules = (
                    AlertRule.objects.select_for_update()
                    .filter(
                        tenant_id=t,
                        source__in=("realtime", "either"),
                        enabled=True,
                        archived_at=None,
                    )
                    .order_by("id")
                )
                for rule in rules:
                    if not since(rule, row):
                        continue
                    outcome = "digest_only"
                    if rule.trigger in ("after_scan", "both"):
                        seed = f"{row.issue_id}/{row.occurrence}/{rule.effective_since.isoformat()}"
                        key = "issue/" + hashlib.sha256(seed.encode()).hexdigest()[:48]
                        n = send_to_outbox(rule, key, [row])
                        count += n
                        outcome = "queued" if n else "already_evaluated_or_no_recipient"
                    decisions.append(
                        {
                            "rule": str(rule.pk),
                            "revision": rule.effective_since.isoformat(),
                            "outcome": outcome,
                        }
                    )
            row.details = {
                **row.details,
                "handoff": reason or ("evaluated" if decisions else "no_subscription"),
                "rules": decisions,
            }
            row.routed_at = now
            row.save(update_fields=["routed_at", "details"])
    return count


def digest(t, key, day):
    start = datetime.combine(day, datetime.min.time(), UTC)
    end = start + timedelta(days=1)
    now = timezone.now()
    if end > now:
        return 0
    with rls_transaction(str(t)):
        rule = (
            AlertRule.objects.select_for_update()
            .filter(
                pk=key,
                tenant_id=t,
                enabled=True,
                archived_at=None,
                source__in=("either", "realtime"),
                trigger__in=("daily", "both"),
            )
            .first()
        )
        if not rule or rule.effective_since >= end:
            return 0
        event = (
            "digest/"
            + day.isoformat()
            + "/"
            + hashlib.sha256(rule.effective_since.isoformat().encode()).hexdigest()[:16]
        )
        # A capped drain can leave work for the next tick. Do not seal a
        # partial daily evaluation while observations still await routing.
        if (
            observations(t)
            .filter(observed__gte=start, observed__lt=end, routed_at=None)
            .exists()
        ):
            return 0
        if AlertEvaluation.objects.filter(tenant_id=t, rule=rule, event=event).exists():
            return 0
        rows = (
            observations(t)
            .filter(observed__gte=start, observed__lt=end, status="FAIL")
            .order_by("observed", "pk")
        )
        latest = {}
        for row in rows.iterator(chunk_size=100):
            if (
                since(rule, row)
                and not eligible(row, now)
                and row.details.get("handoff") == "evaluated"
                and any(
                    x["rule"] == str(key)
                    and x["revision"] == rule.effective_since.isoformat()
                    for x in row.details.get("rules", [])
                )
            ):
                latest[(row.issue_id, row.source)] = row
        if not latest:
            return 0
        return send_to_outbox(rule, event, list(latest.values()))


def outgoing(t, notice):
    now = timezone.now()
    rows = observations(t).filter(
        pk__in=notice.summary["observations"],
        issue__connection__provider_id__in=notice.providers,
    )
    selected = {
        r.issue_id: r
        for r in rows
        if not eligible(r, now) and since(notice.evaluation.rule, r)
    }
    return counts(selected.values())


def preview(t, allowed, raw, source):
    condition = alerting.condition(raw, allowed)
    validate(t, source, allowed, condition)
    conns = RealtimeConnection.objects.filter(
        tenant_id=t, provider__tenant_id=t, provider_id__in=allowed
    ).select_related("provider")
    selected = condition["filter"].get("provider_id")
    health = {
        str(c.pk): ready(c)
        for c in conns
        if entitled(c) and (not selected or str(c.provider_id) in selected)
    }
    now = timezone.now()
    current = {}
    for row in (
        observations(t)
        .filter(
            issue__connection_id__in=health.keys(), issue__opened=True, status="FAIL"
        )
        .order_by("observed")
        .iterator(chunk_size=100)
    ):
        if (
            (source == "either" or row.source == source)
            and matches(condition["filter"], row)
            and not eligible(row, now)
        ):
            current[row.issue_id] = row
    return {
        "matched": bool(current),
        "evaluation_failed": False,
        "summary": counts(current.values()),
        "coverage": {
            "state": "Ready" if health and all(health.values()) else "Degraded",
            "source": source,
            "accounts": len(health),
        },
    }
