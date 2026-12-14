"""Alert scope is always the intersection of current author and recipient access."""

from datetime import UTC, datetime, time, timedelta

from allauth.account.models import EmailAddress
from api import alert_coverage, alert_ownership
from api.db_router import MainRouter
from api.db_utils import rls_transaction
from api.models import (
    AlertEvaluation,
    AlertNotice,
    AlertRule,
    Finding,
    Membership,
    Provider,
    Scan,
    SeverityChoices,
    StateChoices,
    StatusChoices,
)
from api.rbac.permissions import (
    Permissions,
    get_providers,
    get_role,
    get_user_roles,
    roles_have_permissions,
)
from django.contrib.postgres.aggregates import ArrayAgg
from django.core import signing
from django.db import transaction
from django.db.models import Count, Exists, OuterRef, Subquery
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

FILTERS = {
    "provider_type__in": "provider_type",
    "provider_id__in": "provider_id",
    "severity__in": "severity",
    "region__in": "resource_regions",
    "service__in": "resource_services",
    "category__in": "categories",
    "resource_type__in": "resource_types",
    "resource_groups__in": "resource_groups",
    "delta": "delta",
    "resource_uid__in": "resource_uid",
    "check_id__in": "check_id",
}
LOOKUPS = {
    "provider_type": "scan__provider__provider__in",
    "provider_id": "scan__provider_id__in",
    "severity": "severity__in",
    "resource_groups": "resource_groups__in",
    "delta": "delta__in",
    "categories": "categories__overlap",
    "resource_regions": "resource_regions__overlap",
    "resource_services": "resource_services__overlap",
    "resource_types": "resource_types__overlap",
    "check_id": "check_id__in",
    "resource_uid": "resources__uid__in",
}


def members(tenant):
    return (
        Membership.objects.using(MainRouter.admin_db)
        .select_related("user")
        .filter(tenant_id=tenant, user__is_active=True)
    )


def recipient_directory(tenant):
    verified = EmailAddress.objects.using(MainRouter.admin_db).filter(
        user_id=OuterRef("user_id"),
        email__iexact=OuterRef("user__email"),
        verified=True,
    )
    return (
        members(tenant)
        .annotate(email_verified=Exists(verified))
        .order_by("user__email")
    )


def access(tenant, user_id, manage=False):
    member = members(tenant).filter(user_id=user_id).first()
    if not member:
        return None
    user = member.user
    if manage and not roles_have_permissions(
        get_user_roles(user, tenant), [Permissions.MANAGE_ALERTS]
    ):
        return None
    try:
        role = get_role(user, tenant)
    except PermissionDenied:
        return None
    providers = (
        Provider.objects.filter(tenant_id=tenant)
        if role.unlimited_visibility
        else get_providers(role)
    )
    return user, set(
        map(str, providers.filter(tenant_id=tenant).values_list("id", flat=True))
    )


def targets(tenant, emails):
    wanted = {e.strip().lower() for e in emails}
    result = {
        str(m.user_id): m.user.email.lower()
        for m in members(tenant)
        if m.user.email.lower() in wanted
    }
    if len(result) != len(wanted) or set(result.values()) != wanted:
        raise ValidationError("Select active members of this organisation.")
    return result


def condition(raw, allowed):
    def invalid():
        raise ValidationError(
            "Choose supported finding filters within your provider access."
        )

    if (
        not isinstance(raw, dict)
        or set(raw) != {"op", "filter", "value"}
        or raw["op"] != "count_gte"
        or type(raw["value"]) is not int
        or raw["value"] != 1
    ):
        invalid()
    fields = raw["filter"]
    if not isinstance(fields, dict) or not fields or fields.keys() - LOOKUPS.keys():
        invalid()
    clean = {}
    for key, values in fields.items():
        if (
            not isinstance(values, list)
            or not 1 <= len(values) <= 100
            or not all(
                isinstance(v, str) and v.strip() and len(v) <= 512 for v in values
            )
        ):
            invalid()
        clean[key] = list(dict.fromkeys(v.strip() for v in values))
    if set(clean.get("severity", [])) - {v for v, _ in SeverityChoices} or set(
        clean.get("delta", [])
    ) - set(Finding.DeltaChoices.values):
        invalid()
    if set(clean.get("provider_id", [])) - allowed:
        invalid()
    return {"op": "count_gte", "filter": clean, "value": 1}


def update_rule(rule, changes):
    """Keep the original activation time across labels and equivalent filter edits."""
    since = rule.effective_since
    previous = delivery_policy(rule)
    for key, value in changes.items():
        setattr(rule, key, value)
    rule.policy_changed_at = (
        timezone.now() if previous != delivery_policy(rule) else since
    )
    rule.save()


def delivery_policy(rule):
    condition = rule.condition
    # Values within each field are alternatives. Their display order has no effect.
    filters = {key: sorted(values) for key, values in condition["filter"].items()}
    return (
        rule.enabled,
        rule.trigger,
        rule.source,
        rule.recipients,
        rule.team_id,
        rule.backup_id,
        rule.provider_scope,
        {**condition, "filter": filters},
    )


def seed(bag, allowed, tenant, user):
    if not isinstance(bag, dict) or len(bag) > 60:
        raise ValidationError("Invalid filters.")
    fields = {}
    omissions = []
    for key, value in bag.items():
        name = key.removeprefix("filter[").removesuffix("]")
        field = FILTERS.get(name)
        items = value if isinstance(value, list) else [value]
        if not all(isinstance(i, str) for i in items):
            raise ValidationError("Invalid filter value.")
        values = [v.strip() for item in items for v in item.split(",") if v.strip()]
        if not values:
            continue
        if field:
            fields.setdefault(field, []).extend(values)
            continue
        if name == "finding_group_id":
            raise ValidationError("Use a check ID instead of a finding group.")
        if (name in ("status", "status__in") and set(values) == {"FAIL"}) or (
            name == "muted" and set(values) == {"false"}
        ):
            continue
        if name in ("status", "status__in", "muted"):
            reason = "Alerts always count unmuted failures."
        elif name.startswith(
            ("scan", "date", "inserted_at", "updated_at", "first_seen")
        ):
            reason = "A recurring alert evaluates new scans."
        else:
            reason = "This filter is unavailable for recurring alerts."
        omissions.append({"field": name[:96], "reason": reason})
    rule = condition({"op": "count_gte", "filter": fields, "value": 1}, allowed)
    if omissions:
        proof = [str(tenant), str(user), rule, omissions]
        rule["review_token"] = signing.dumps(
            proof, salt="alerts.findings", compress=True
        )
    return {"condition": rule, "schema_version": 1, "omissions": omissions}


def reviewed_condition(data, allowed, tenant, user):
    raw = data.get("condition")
    accepted = data.pop("acknowledge_omissions", False)
    proof = raw.pop("review_token", None) if isinstance(raw, dict) else None
    if proof is not None:
        try:
            if not isinstance(proof, str) or len(proof) > 65536:
                raise signing.BadSignature
            stamp = signing.loads(proof, salt="alerts.findings", max_age=3600)
        except signing.BadSignature as err:
            raise ValidationError("Prepare the filters again from Findings.") from err
        if not accepted or stamp[:3] != [str(tenant), str(user), raw]:
            raise ValidationError(
                "Review the omitted filters and confirm the new scope."
            )
    elif accepted:
        raise ValidationError("Missing Findings review.")
    if "condition" in data:
        data["condition"] = condition(raw, allowed)
    return stamp[3] if proof is not None else []


def completed(tenant, providers):
    return Scan.objects.filter(
        tenant_id=tenant,
        provider__tenant_id=tenant,
        provider_id__in=providers,
        state=StateChoices.COMPLETED,
        completed_at__isnull=False,
    )


def summary(tenant, scans, fields, *, capture_ids=False, restrict_to=None):
    # Keep the partitioned result rows in PostgreSQL. Never persist raw evidence in an alert.
    rows = Finding.objects.filter(
        tenant_id=tenant,
        scan__tenant_id=tenant,
        scan_id__in=Subquery(scans),
        muted=False,
        status=StatusChoices.FAIL,
        **{LOOKUPS[k]: v for k, v in fields.items()},
    )
    # A monitor mute also covers the linked legacy scan. Preserve its
    # evidence but never re-queue a suppressed send after the mute expires.
    from api.models import MonitorObservation
    from django.db.models import F, Q

    excluded = (
        MonitorObservation.objects.filter(
            tenant_id=tenant, issue__tenant_id=tenant, source="scan"
        )
        .filter(
            Q(decision="muted")
            | Q(issue__recheck=True)
            | Q(
                issue__mutes__tenant_id=tenant,
                issue__mutes__inserted_at__gte=F("inserted_at"),
            )
        )
        .values("reference")
    )
    rows = rows.exclude(pk__in=Subquery(excluded))
    if "resource_uid" in fields:
        rows = rows.filter(resources__tenant_id=tenant)
    if restrict_to is not None:
        rows = rows.filter(pk__in=Subquery(restrict_to))
    groups = (
        rows.order_by()
        .values("severity", "scan__provider_id")
        .annotate(total=Count("id", distinct=True))
    )
    # Derive the email snapshot and its counts from the same database read.
    finding_ids = None
    if capture_ids:
        groups = groups.annotate(match_ids=ArrayAgg("id", distinct=True))
        finding_ids = []
    counts = {}
    seen = set()
    for group in groups:
        if finding_ids is not None:
            finding_ids.extend(group["match_ids"])
        severity = str(group["severity"])
        counts[severity] = counts.get(severity, 0) + group["total"]
        seen.add(str(group["scan__provider_id"]))
    return (
        {
            "finding_count_total": sum(counts.values()),
            "counts_by_severity": counts,
            "top_severity": next(
                (
                    s
                    for s in ("critical", "high", "medium", "low", "informational")
                    if s in counts
                ),
                None,
            ),
        },
        sorted(seen),
        finding_ids,
    )


def preview(tenant, allowed, raw):
    filters = condition(raw, allowed)["filter"]
    scans, latest, coverage = alert_coverage.choose(
        tenant, completed(tenant, allowed), allowed, filters
    )
    result, _, _ = summary(tenant, scans, filters, restrict_to=latest)
    return {
        "summary": result,
        "matched": bool(result["finding_count_total"]),
        "evaluation_failed": False,
        "coverage": coverage,
    }


def visible_notices(tenant, user):
    auth = access(tenant, user.pk)
    if auth is None:
        return AlertNotice.objects.none()
    _, allowed = auth
    # PostgreSQL JSON containment requires every contributing provider to remain visible.
    return AlertNotice.objects.filter(
        tenant_id=tenant,
        recipient=user.pk,
        evaluation__tenant_id=tenant,
        evaluation__rule__tenant_id=tenant,
        providers__contained_by=list(allowed),
    ).defer("delivery_finding_ids", "inbox_finding_ids")


def evaluate(tenant, rule_id, *, scan_id=None, day=None, recovered_by=None):
    if (day is None) == (scan_id is None):
        raise ValueError("Specify one scan or digest date.")
    with rls_transaction(str(tenant)), transaction.atomic():
        rule = (
            AlertRule.objects.select_for_update()
            .filter(
                tenant_id=tenant, pk=rule_id, enabled=True, archived_at__isnull=True
            )
            .first()
        )
        if not rule:
            return 0
        if rule.source != "scan":
            if recovered_by:
                raise ValidationError(
                    "Historical backfill is only available for scan subscriptions."
                )
            if day is not None:
                from api.realtime.dispatch import digest

                return digest(tenant, rule_id, day)
            return 0
        event = "scan/" + str(scan_id) if scan_id else "daily/" + day.isoformat()
        if (
            rule.trigger not in ("both", "after_scan" if scan_id else "daily")
            or rule.evaluations.filter(tenant_id=tenant, event=event).exists()
        ):
            return 0
        auth = alert_ownership.grant(rule)
        if not auth:
            return 0
        allowed, owners = auth
        fields = rule.condition["filter"]
        allowed = alert_coverage.provider_ids(tenant, allowed, fields)
        scans = completed(tenant, allowed)
        if scan_id:
            scans = scans.filter(pk=scan_id, completed_at__gte=rule.effective_since)
        else:
            start = datetime.combine(day, time.min, UTC)
            end = start + timedelta(days=1)
            if end > timezone.now() or rule.effective_since >= end:
                return 0
            scans = scans.filter(
                completed_at__gte=max(rule.effective_since, start), completed_at__lt=end
            )
        if not scans.exists():
            return 0
        source, latest, coverage = alert_coverage.choose(tenant, scans, allowed, fields)
        record = AlertEvaluation.objects.create(
            tenant_id=tenant,
            rule=rule,
            event=event,
            snapshot=alert_ownership.snapshot(rule),
            coverage=coverage,
            recovered_by=recovered_by,
        )
        created = 0
        recipients = {**dict.fromkeys(owners), **rule.recipients}
        for uid, email in recipients.items():
            auth = access(tenant, uid)
            if not auth:
                continue
            member, ids = auth
            if email and member.email.lower() != email:
                continue
            scoped = source.filter(provider_id__in=ids)
            data, providers, finding_ids = summary(
                tenant,
                scoped,
                fields,
                capture_ids=True,
                restrict_to=latest,
            )
            if not data["finding_count_total"]:
                continue
            AlertNotice.objects.create(
                tenant_id=tenant,
                evaluation=record,
                recipient=uid,
                title=rule.name,
                summary=data,
                providers=providers,
                delivery_finding_ids=finding_ids if email else None,
                inbox_finding_ids=None if email else finding_ids,
                email_status="queued" if email else "in_app_only",
            )
            created += 1
        return created


def on_scan(tenant, scan_id):
    from api.realtime import dispatch, journey

    journey.ingest_scan(tenant, scan_id)
    with rls_transaction(str(tenant)):
        ids = list(
            AlertRule.objects.filter(
                tenant_id=tenant, enabled=True, trigger__in=["after_scan", "both"]
            ).values_list("pk", flat=True)
        )
    return sum(evaluate(tenant, key, scan_id=scan_id) for key in ids) + dispatch.drain(
        tenant
    )
