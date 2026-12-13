"""Admission limits, per-binding health and opt-in retention for Data Discovery."""

import hashlib
import json
import os
from collections import Counter
from datetime import timedelta
from uuid import UUID

from api.discovery_models import ACTIVE
from api.models import (
    DiscoveryAttempt,
    DiscoveryEvent,
    DiscoveryFinding,
    DiscoveryRun,
    DiscoverySource,
)
from django.db import connection, transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError

# Rolling 24-hour admission limits. Failed/cancelled runs keep their reservations.
DEFAULTS = {
    "active": 2,
    "runs": 32,
    "bytes": 4 * 1024**3,
    "units": 10000,
    "seconds": 14400,
    "retention_days": None,
    "hold": False,
}


def controls(tenant):
    try:
        document = json.loads(os.environ.get("DISCOVERY_TENANT_CONTROLS", "{}"))
        if not isinstance(document, dict):
            raise ValueError
        for key, values in document.items():
            if (
                str(UUID(key)) != key
                or not isinstance(values, dict)
                or values.keys() - DEFAULTS.keys()
            ):
                raise ValueError
            for name, value in values.items():
                if name == "hold":
                    if type(value) is not bool:
                        raise ValueError
                elif type(value) is not int or value < 1:
                    raise ValueError
                elif name == "retention_days" and not 2 <= value <= 36500:
                    raise ValueError
        return {**DEFAULTS, **document.get(str(tenant), {})}
    except (TypeError, ValueError, AttributeError):
        raise ValidationError("Invalid discovery operator controls.") from None


def reservation(policy):
    limits = policy.settings if policy else {"bytes": 1, "units": 1, "seconds": 120}
    return {key: limits[key] for key in ("bytes", "units", "seconds")}


def usage(tenant):
    since = timezone.now() - timedelta(days=1)
    runs = (
        DiscoveryRun.objects.filter(tenant_id=tenant)
        .filter(Q(inserted_at__gte=since) | Q(state__in=ACTIVE))
        .select_related("policy")
    )
    totals = Counter(dict.fromkeys(("active", "runs", "units", "bytes", "seconds"), 0))
    for run in runs.iterator():
        totals["runs"] += 1
        totals["active"] += int(run.state in ACTIVE)
        totals.update(reservation(run.policy))
    return totals


def admit(tenant, policy):
    """Serialize reservations for one tenant, including requests for distinct sources."""
    if not connection.in_atomic_block:
        raise RuntimeError("Admission requires an atomic scan request")
    key = hashlib.sha256(f"discovery:{tenant}".encode()).digest()[:8]
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT pg_advisory_xact_lock(%s)", [int.from_bytes(key, signed=True)]
        )
    caps = controls(tenant)
    totals = usage(tenant)
    for name, increment in {"active": 1, "runs": 1, **reservation(policy)}.items():
        if totals[name] + increment > caps[name]:
            raise ValidationError(
                f"Tenant discovery {name} limit reached.", code="budget"
            )


def status(source):
    now = timezone.now()
    since = now - timedelta(days=1)
    scoped = source.runs.filter(tenant_id=source.tenant_id)
    runs = scoped.filter(Q(inserted_at__gte=since) | Q(state__in=ACTIVE))
    states, outcomes, usage_counts, coverage = (
        Counter(),
        Counter(),
        Counter(),
        Counter(),
    )
    alerts = set()
    for run in runs.iterator():
        states[run.state] += 1
        coverage[run.coverage] += 1
        outcomes.update(run.summary.get("outcomes", {}))
        usage_counts.update(run.summary.get("usage", {}))
        usage_counts["inspected_bytes"] += run.summary.get("bytes", 0)
        if run.state in (
            "REQUESTED",
            "CANCEL_REQUESTED",
        ) and run.updated_at < now - timedelta(minutes=5):
            alerts.add("CONTROL_STALLED")
        if run.state == "FAILED":
            alerts.add("RUN_FAILED")
        if run.summary.get("reason") in (
            "UNIT_LIMIT",
            "BYTE_LIMIT",
            "TIME_LIMIT",
            "THROTTLED",
            "NETWORK_ERROR",
            "WRONG_ACCOUNT",
            "DENIED",
            "KMS_DENIED",
        ):
            alerts.add(run.summary["reason"])
    if states["CANCEL_REQUESTED"]:
        alerts.add("STOP_PENDING")
    if not source.enabled and source.grant_pending:
        alerts.add("REVOCATION_PENDING")
    if outcomes["DENIED"] or outcomes["KMS_DENIED"]:
        alerts.add("ACCESS_DENIED")
    if DiscoveryAttempt.objects.filter(
        tenant_id=source.tenant_id,
        run__in=scoped.filter(state__in=ACTIVE),
        state__in=("CLAIMED", "RUNNING", "FINALISING"),
        deadline__lte=now,
    ).exists():
        alerts.add("LEASE_EXPIRED")
    totals, limits = usage(source.tenant_id), controls(source.tenant_id)
    for key, value in totals.items():
        if value >= limits[key]:
            alerts.add("LIMIT_" + key.upper())
    return {
        "at": now.isoformat(),
        "runs": sum(states.values()),
        "states": states,
        "outcomes": outcomes,
        "coverage": coverage,
        "inspected_bytes": usage_counts.pop("inspected_bytes", 0),
        "measured": usage_counts,
        "tenant_reserved": totals,
        "tenant_limits": {k: limits[k] for k in totals},
        "alerts": sorted(alerts),
    }


@transaction.atomic
def retention(source, *, apply=False):
    """Expire bounded batches of terminal run evidence while preserving open reviews."""
    limits = controls(source.tenant_id)
    days = limits["retention_days"]
    result = {"days": days, "hold": limits["hold"], "eligible": 0, "deleted": 0}
    if not days or limits["hold"]:
        return result
    source = DiscoverySource.objects.select_for_update().get(
        pk=source.pk, tenant_id=source.tenant_id
    )
    cutoff = timezone.now() - timedelta(days=days)
    protected = DiscoveryFinding.objects.filter(
        tenant_id=source.tenant_id, policy__source=source
    ).filter(
        ~Q(status="RESOLVED")
        | Q(updated_at__gte=cutoff)
        | Q(events__inserted_at__gte=cutoff)
    )
    events = DiscoveryEvent.objects.filter(
        tenant_id=source.tenant_id, source=source, run__isnull=False
    ).filter(Q(inserted_at__gte=cutoff) | Q(issue__in=protected))
    candidates = (
        source.runs.filter(
            tenant_id=source.tenant_id,
            finished__lt=cutoff,
            state__in=("COMPLETED", "CANCELLED", "FAILED"),
        )
        .exclude(attempts__state__in=("CLAIMED", "RUNNING", "FINALISING"))
        .exclude(pk__in=protected.values("last_run_id"))
        .exclude(pk__in=events.values("run_id"))
    )
    ids = list(
        candidates.select_for_update()
        .order_by("finished", "id")
        .values_list("id", flat=True)[:100]
    )
    result["eligible"] = len(ids)
    if apply and ids:
        _, counts = candidates.filter(id__in=ids).delete()
        result["deleted"] = counts.get(DiscoveryRun._meta.label, 0)
        if result["deleted"] != len(ids) or source.runs.filter(pk__in=ids).exists():
            raise RuntimeError("Incomplete discovery retention batch")
    return result
