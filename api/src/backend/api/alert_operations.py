"""Operational status, missed windows, bounded recovery and historical evidence."""

from datetime import UTC, datetime, time, timedelta

from api import alert_coverage, alert_ownership, alerting
from api.models import AlertEvaluation, AlertNotice, AlertRule, Finding, Role
from django.utils import timezone
from rest_framework.exceptions import ValidationError

AUTO_WINDOW = timedelta(hours=48)
RECOVERY_WINDOW = timedelta(days=30)
MAX_BACKFILL = timedelta(days=7)


def missing(rule, allowed, now):
    """Only completed, eligible work outside the automatic window can be backfilled."""
    if rule.source != "scan":
        return {}
    start = max(rule.effective_since, now - RECOVERY_WINDOW)
    eligible = alert_coverage.provider_ids(
        rule.tenant_id, allowed, rule.condition["filter"]
    )
    query = alerting.completed(rule.tenant_id, eligible).filter(
        completed_at__gte=start, completed_at__lt=now
    )
    since = now.date() - timedelta(days=1)
    seen = set(
        AlertEvaluation.objects.filter(
            tenant_id=rule.tenant_id, rule=rule, inserted_at__gte=start
        ).values_list("event", flat=True)
    )
    events = {}
    for sid, dt in query.order_by("completed_at", "id").values_list(
        "pk", "completed_at"
    ):
        key = "scan/" + str(sid)
        if rule.trigger != "daily" and dt < now - AUTO_WINDOW and key not in seen:
            events[key] = dt
        day = dt.astimezone(UTC).date()
        key = "daily/" + day.isoformat()
        midnight = datetime.combine(day, time.min, UTC)
        if (
            rule.trigger != "after_scan"
            and day < since
            and key not in seen
            and midnight >= now - RECOVERY_WINDOW
        ):
            events[key] = midnight
    return dict(sorted(events.items(), key=lambda entry: entry[1]))


def capture(rule):
    now = timezone.now()
    auth = alert_ownership.grant(rule)
    gaps = missing(rule, auth[0], now) if auth else {}
    processing = {
        "checked_at": now.isoformat(),
        "error": False,
        "gaps": {event: dt.isoformat() for event, dt in gaps.items()},
    }
    AlertRule.objects.filter(
        pk=rule.pk, tenant_id=rule.tenant_id, updated_at=rule.updated_at
    ).update(processing=processing)


def health(rule, user, allowed):
    tenant = rule.tenant_id
    now = timezone.now()
    auth = alert_ownership.grant(rule)
    last = (
        AlertEvaluation.objects.filter(
            rule=rule, tenant_id=tenant, inserted_at__gte=rule.effective_since
        )
        .order_by("-inserted_at")
        .first()
    )
    processing = rule.processing or {}
    gaps = missing(rule, auth[0], now) if auth and rule.enabled else {}
    if not rule.enabled:
        state = "disabled"
    elif not auth:
        state = "degraded" if rule.team_id else "no_access"
    elif processing.get("error"):
        state = "worker_error"
    elif gaps:
        state = "missed"
    elif not last:
        state = "not_evaluated"
    elif AlertNotice.objects.filter(tenant_id=tenant, evaluation=last).exists():
        state = "matched"
    elif (last.coverage or {}).get("state") != "evaluated":
        state = "partial"
    else:
        state = "no_match"
    can_assign = alert_ownership.org_admin(tenant, user)
    choices = []
    backups = []
    if can_assign:
        choices = [
            {"id": str(r.pk), "name": r.name}
            for r in Role.objects.filter(tenant_id=tenant).order_by("name")
        ]
        backups = [
            {"id": str(m.user_id), "email": m.user.email}
            for m in alerting.members(tenant)
            .filter(user__roles__tenant_id=tenant, user__roles__manage_alerts=True)
            .distinct()
        ]
    tomorrow = datetime.combine(now.date() + timedelta(days=1), time.min, UTC)
    return {
        "state": state,
        "name": rule.name,
        "version": rule.updated_at.isoformat(),
        "effective_since": rule.effective_since.isoformat(),
        "last_evaluation": last.inserted_at.isoformat() if last else None,
        "last_outcome": last.event if last else None,
        "checked_at": processing.get("checked_at"),
        "last_success": processing.get("last_success")
        if processing.get("error")
        else processing.get("checked_at"),
        "next_digest": tomorrow.isoformat()
        if rule.enabled and rule.trigger != "after_scan"
        else None,
        "missing_count": len(gaps),
        "missing": [{"event": k, "at": v.isoformat()} for k, v in gaps.items()],
        "revisions": [
            {
                k: v
                for k, v in item.items()
                if k in ("action", "actor", "version", "team_id", "backup_id")
            }
            for item in rule.revisions or []
        ],
        "team_id": str(rule.team_id) if rule.team_id else None,
        "backup_id": str(rule.backup_id) if rule.backup_id else None,
        "provider_scope": rule.provider_scope or [],
        "can_assign": can_assign,
        "teams": choices,
        "backups": backups,
        "providers": [
            {"id": str(p.id), "name": p.alias or p.uid}
            for p in alerting.Provider.objects.filter(
                tenant_id=tenant, id__in=allowed
            ).order_by("alias")
        ],
    }


def backfill(rule, user, params):
    alert_ownership.require_version(rule, params["version"])
    start, end = params["start"], params["end"]
    now = timezone.now()
    auth = alert_ownership.grant(rule)
    if (
        not rule.enabled
        or not auth
        or not now - RECOVERY_WINDOW <= start < end <= now
        or end - start > MAX_BACKFILL
    ):
        raise ValidationError(
            "Choose up to seven days within the last 30 days for an active, authorised rule."
        )
    count = 0
    recovered = 0
    for event, stamp in missing(rule, auth[0], now).items():
        if start <= stamp < end:
            kind, key = event.split("/")
            args = {"scan_id": key} if kind == "scan" else {"day": stamp.date()}
            count += alerting.evaluate(
                rule.tenant_id, rule.id, recovered_by=user, **args
            )
            recovered += 1
    return {"created": count, "recovered": recovered}


def evidence(notice, page):
    try:
        number = int(page)
    except (TypeError, ValueError) as err:
        raise ValidationError("Invalid evidence page.") from err
    if number < 1 or number > 10000000:
        raise ValidationError("Invalid evidence page.")
    snapshot = notice.evaluation.snapshot or {}
    ids = notice.inbox_finding_ids or notice.delivery_finding_ids or []
    limit = 20
    selected = ids[(number - 1) * limit : number * limit]
    visible = Finding.objects.filter(
        tenant_id=notice.tenant_id,
        scan__tenant_id=notice.tenant_id,
        scan__provider__tenant_id=notice.tenant_id,
        scan__provider_id__in=notice.providers,
        pk__in=selected,
    ).select_related("scan")
    matches = [
        {
            "id": str(f.pk),
            "scan_id": str(f.scan_id),
            "check_id": f.check_id,
            "severity": str(f.severity),
            "status": str(f.status),
            "muted": f.muted,
            "observed_at": f.inserted_at.isoformat(),
            "completed_at": f.scan.completed_at.isoformat()
            if f.scan.completed_at
            else None,
            "regions": f.resource_regions or [],
        }
        for f in visible.order_by("pk")
    ]
    condition = snapshot.get("condition")
    if condition:
        # A recipient may see fewer providers than the original editor.
        fields = condition["filter"].copy()
        if "provider_id" in fields:
            fields["provider_id"] = [
                p for p in fields["provider_id"] if p in notice.providers
            ]
        condition = {**condition, "filter": fields}
    return {
        "availability": "legacy"
        if not ids
        else "incomplete"
        if len(matches) != len(selected)
        else "available",
        "snapshot": {
            "condition": condition,
            "version": snapshot.get("version"),
            "trigger": snapshot.get("trigger"),
        },
        "title": notice.title,
        "archived": notice.evaluation.rule.archived_at is not None,
        "event": notice.evaluation.event,
        "matched_at": notice.inserted_at.isoformat(),
        "summary": notice.summary,
        "page": number,
        "pages": max(1, (len(ids) + limit - 1) // limit),
        "matches": matches,
    }
