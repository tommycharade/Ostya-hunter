"""Alert scope is always the intersection of current author and recipient access."""

from datetime import UTC, datetime, time, timedelta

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
from django.db import transaction
from django.db.models import Count, Subquery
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


def seed(bag, allowed):
    if not isinstance(bag, dict) or len(bag) > 60:
        raise ValidationError("Invalid filters.")
    fields = {}
    for key, value in bag.items():
        field = FILTERS.get(key.removeprefix("filter[").removesuffix("]"))
        if not field:
            if value and key in ("filter[finding_group_id]", "finding_group_id"):
                raise ValidationError("Use a check ID instead of a finding group.")
            continue
        items = value if isinstance(value, list) else [value]
        if not all(isinstance(i, str) for i in items):
            raise ValidationError("Invalid filter value.")
        values = [v.strip() for item in items for v in item.split(",") if v.strip()]
        if values:
            fields[field] = values
    return condition({"op": "count_gte", "filter": fields, "value": 1}, allowed)


def completed(tenant, providers):
    return Scan.objects.filter(
        tenant_id=tenant,
        provider__tenant_id=tenant,
        provider_id__in=providers,
        state=StateChoices.COMPLETED,
        completed_at__isnull=False,
    )


def latest(scans):
    return (
        scans.order_by("provider_id", "-completed_at", "-id")
        .distinct("provider_id")
        .values("id")
    )


def summary(tenant, scans, fields):
    # Keep the partitioned result rows in PostgreSQL. Never persist raw evidence in an alert.
    rows = Finding.objects.filter(
        tenant_id=tenant,
        scan__tenant_id=tenant,
        scan_id__in=Subquery(scans),
        muted=False,
        status=StatusChoices.FAIL,
        **{LOOKUPS[k]: v for k, v in fields.items()},
    )
    if "resource_uid" in fields:
        rows = rows.filter(resources__tenant_id=tenant)
    groups = (
        rows.order_by()
        .values("severity", "scan__provider_id")
        .annotate(total=Count("id", distinct=True))
    )
    counts = {}
    seen = set()
    for group in groups:
        severity = str(group["severity"])
        counts[severity] = counts.get(severity, 0) + group["total"]
        seen.add(str(group["scan__provider_id"]))
    return {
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
    }, sorted(seen)


def preview(tenant, allowed, raw):
    filters = condition(raw, allowed)["filter"]
    result, _ = summary(tenant, latest(completed(tenant, allowed)), filters)
    return {
        "summary": result,
        "matched": bool(result["finding_count_total"]),
        "evaluation_failed": False,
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
    )


def evaluate(tenant, rule_id, *, scan_id=None, day=None):
    if (day is None) == (scan_id is None):
        raise ValueError("Specify one scan or digest date.")
    with rls_transaction(str(tenant)), transaction.atomic():
        rule = (
            AlertRule.objects.select_for_update()
            .filter(tenant_id=tenant, pk=rule_id, enabled=True)
            .first()
        )
        if not rule:
            return 0
        event = "scan/" + str(scan_id) if scan_id else "daily/" + day.isoformat()
        if (
            rule.trigger not in ("both", "after_scan" if scan_id else "daily")
            or rule.evaluations.filter(tenant_id=tenant, event=event).exists()
        ):
            return 0
        author = access(tenant, rule.author, manage=True)
        if not author:
            return 0
        _, allowed = author
        fields = rule.condition["filter"]
        if set(fields.get("provider_id", [])) - allowed:
            return 0
        scans = completed(tenant, allowed)
        if scan_id:
            scans = scans.filter(pk=scan_id, completed_at__gte=rule.updated_at)
        else:
            start = datetime.combine(day, time.min, UTC)
            end = start + timedelta(days=1)
            if end > timezone.now() or rule.updated_at >= end:
                return 0
            scans = scans.filter(
                completed_at__gte=max(rule.updated_at, start), completed_at__lt=end
            )
        if not scans.exists():
            return 0
        record = AlertEvaluation.objects.create(
            tenant_id=tenant, rule=rule, event=event
        )
        created = 0
        recipients = {str(rule.author): None, **rule.recipients}
        for uid, email in recipients.items():
            auth = access(tenant, uid)
            if not auth:
                continue
            member, ids = auth
            if email and member.email.lower() != email:
                continue
            scoped = scans.filter(provider_id__in=ids)
            data, providers = summary(
                tenant,
                scoped.order_by().values("id") if scan_id else latest(scoped),
                fields,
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
                email_status="queued" if email else "in_app_only",
            )
            created += 1
        return created


def on_scan(tenant, scan_id):
    with rls_transaction(str(tenant)):
        ids = list(
            AlertRule.objects.filter(
                tenant_id=tenant, enabled=True, trigger__in=["after_scan", "both"]
            ).values_list("pk", flat=True)
        )
    return sum(evaluate(tenant, key, scan_id=scan_id) for key in ids)
