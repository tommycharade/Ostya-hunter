"""One immutable policy per schedule revision and one disposition per UTC slot."""

import hashlib
from datetime import UTC, datetime, timedelta

from api.discovery_models import ACTIVE
from api.models import DiscoveryEvent
from data_discovery.access import may_manage_scan
from data_discovery.contract import require
from data_discovery.operations import controls
from data_discovery.service import audit, create_policy, create_run, current_profile
from django.conf import settings
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

GRACE = timedelta(minutes=15)
FIELDS = ("units", "bytes", "seconds", "mode", "rule", "hours", "frequency", "until")


def available(source):
    return bool(
        settings.DISCOVERY_MANAGED_SCHEDULING is True
        and source.scope.get("timer")
        and source.scope.get("managed")
    )


def next_window(policy, now=None):
    at = (
        (now or timezone.now())
        .astimezone(UTC)
        .replace(minute=0, second=0, microsecond=0)
    )
    freq = policy.settings["frequency"]
    return at + timedelta(hours=freq - at.hour % freq)


def active_policy(source):
    return source.policies.get(
        tenant_id=source.tenant_id, pk=source.schedule or source.paused_policy
    )


def schedule(source, actor, op, fields):
    """Caller holds the tenant and source locks. A one-off run never invokes this."""
    if not source.scope.get("managed"):
        raise ValidationError("A managed runtime is required.")
    if str(fields.get("runtime")) != source.scope.get("runtime"):
        raise ValidationError("Refresh this source before changing the schedule.")
    prior = source.schedule or source.paused_policy
    key = str(fields["key"])
    previous = fields.get("previous")
    if op != "pause":
        if fields.get("confirm_schedule") is not True or not available(source):
            raise ValidationError("Confirm a schedule on a timer-enabled source.")
        if not may_manage_scan(
            source.tenant_id, actor, source.resource.provider, "scheduled"
        ):
            raise PermissionDenied()
        if op == "schedule" and (
            fields.get("until") or fields["frequency"] not in (1, 24)
        ):
            raise ValidationError("A schedule needs a rolling hourly or daily window.")
        existing = source.policies.filter(
            tenant_id=source.tenant_id, settings__schedule_request=key
        ).first()
        if existing:
            if (
                existing.id != source.schedule
                or existing.actor != actor
                or existing.settings["operation"] != op
                or existing.settings["previous"] != str(previous)
                or (
                    op == "schedule"
                    and existing.settings.get("detectors", [])
                    != fields.get("detectors", [])
                )
                or (
                    op == "schedule"
                    and any(existing.settings.get(k) != fields.get(k) for k in FIELDS)
                )
            ):
                raise ValidationError("Schedule request has changed.")
            return
    if previous != prior:
        raise ValidationError("The schedule changed. Refresh Sources.")
    if op == "pause":
        if source.paused_policy and not source.schedule:
            return
        if not source.schedule:
            raise ValidationError("No active schedule.")
        source.paused_policy, source.schedule = source.schedule, None
        source.save(update_fields=["paused_policy", "schedule", "updated_at"])
        audit(source, actor, "SCHEDULE_PAUSED", policy=str(prior))
        return
    if op == "resume":
        if not source.paused_policy or source.schedule:
            raise ValidationError("No paused schedule.")
        old = active_policy(source)
        if old.settings["scope"] != source.scope or not current_profile(old):
            raise ValidationError("Save a new policy for the current runtime.")
        values = old.settings
    else:
        values = fields
    config = {k: values.get(k) for k in FIELDS}
    if values.get("detectors"):
        config["detectors"] = values["detectors"]
    limits = controls(source.tenant_id)
    if (
        any(
            config[k] * (24 // config["frequency"]) > limits[k]
            for k in ("units", "bytes", "seconds")
        )
        or 24 // config["frequency"] > limits["runs"]
    ):
        raise ValidationError("Schedule reservations exceed a daily tenant limit.")
    policy = create_policy(
        source,
        actor,
        {**config, "schedule_request": key, "operation": op, "previous": str(previous)},
    )
    source.paused_policy = None
    source.schedule = policy.pk
    source.save(update_fields=["paused_policy", "schedule", "updated_at"])
    audit(
        source,
        actor,
        "SCHEDULE_RESUMED" if op == "resume" else "SCHEDULE_SAVED",
        revision=policy.revision,
    )


def history(source):
    return DiscoveryEvent.objects.filter(
        tenant_id=source.tenant_id, source=source, occurrence__isnull=False
    )


def record(source, policy, at, outcome, run=None):
    DiscoveryEvent.objects.create(
        tenant_id=source.tenant_id,
        source=source,
        actor=policy.actor,
        action="SCHEDULE_TICK",
        occurrence=at,
        run=run,
        detail={"outcome": outcome, "revision": policy.revision},
    )


def missed(source):
    """Annotate late windows on controller recovery without launching old work."""
    policy = active_policy(source)
    now = timezone.now()
    start = max(policy.inserted_at, now - timedelta(days=1))
    at = next_window(policy, start)
    if at + GRACE >= now:
        return
    seen = set(
        history(source).filter(occurrence__gte=at).values_list("occurrence", flat=True)
    )
    while at + GRACE < now:
        if at not in seen:
            record(source, policy, at, "MISSED")
        at += timedelta(hours=policy.settings["frequency"])


def received(source, b, msg):
    """Called under the organisation and source locks after signature verification."""
    at = datetime.fromisoformat(msg["time"])
    now = timezone.now()
    require(
        available(source)
        and b.get("timer")
        and msg["arn"] == b["schedule"]
        and at.utcoffset() == timedelta(0)
        and at.minute == at.second == at.microsecond == 0
        and now - timedelta(days=1) < at <= now
    )
    if (
        not (source.schedule or source.paused_policy)
        or history(source).filter(occurrence=at).exists()
    ):
        return
    policy = active_policy(source)
    if at.hour % policy.settings["frequency"]:
        return
    if at <= policy.inserted_at:
        reason = "STALE"
    elif source.paused_policy:
        reason = "PAUSED"
    elif at + GRACE < now:
        reason = "MISSED"
    elif (
        not source.validated
        or policy.settings["scope"] != source.scope
        or not current_profile(policy)
    ):
        reason = "STALE"
    elif not may_manage_scan(
        source.tenant_id, policy.actor, source.resource.provider, "scheduled"
    ):
        reason = "DENIED"
    elif source.runs.filter(state__in=ACTIVE).exists():
        reason = "OVERLAP"
    else:
        key = hashlib.sha256(f"{source.binding}|{at.isoformat()}".encode()).hexdigest()
        try:
            run = create_run(
                source, policy.actor, key, policy, intent="scheduled", at=at
            )
        except PermissionDenied:
            reason = "DENIED"
        except ValidationError as exc:
            if exc.get_codes() != ["budget"]:
                raise
            reason = "BUDGET"
        else:
            record(source, policy, at, "QUEUED", run)
            return
    record(source, policy, at, reason)


def overview(source):
    items = [
        {"at": row.occurrence.isoformat(), **row.detail}
        for row in history(source).order_by("-occurrence")[:8]
    ]
    if not (source.schedule or source.paused_policy):
        return {"recent": items}
    policy = active_policy(source)
    return {
        "recent": items,
        "id": str(policy.pk),
        "revision": policy.revision,
        "paused": bool(source.paused_policy),
        "next": next_window(policy).isoformat()
        if source.schedule and available(source)
        else None,
        **{k: policy.settings[k] for k in FIELDS if k != "until"},
    }
