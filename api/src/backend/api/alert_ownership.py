"""Rule ownership, approval history and authorisation for shared operations."""

from api.db_router import MainRouter
from api.models import Membership, Provider, Role
from api.rbac.permissions import get_providers
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import PermissionDenied, ValidationError


def org_admin(tenant, user):
    return (
        Membership.objects.using(MainRouter.admin_db)
        .filter(
            tenant_id=tenant,
            user_id=user,
            role=Membership.RoleChoices.OWNER,
            user__is_active=True,
        )
        .exists()
        or Role.objects.filter(
            tenant_id=tenant, users=user, manage_account=True
        ).exists()
    )


def team_scope(tenant, role):
    providers = (
        Provider.objects.filter(tenant_id=tenant)
        if role.unlimited_visibility
        else get_providers(role)
    )
    return set(
        map(
            str,
            providers.filter(tenant_id=tenant)
            .exclude(connected=False)
            .values_list("id", flat=True),
        )
    )


def grant(rule):
    """Return the authorised provider ceiling and the current default inbox owners."""
    from api.alerting import access, members

    tenant = rule.tenant_id
    if rule.archived_at:
        return None
    if not rule.team_id:
        owner = access(tenant, rule.author, manage=True)
        if owner is None:
            return None
        allowed = owner[1]
        recipients = {str(rule.author)}
    else:
        team = Role.objects.filter(pk=rule.team_id, tenant_id=tenant).first()
        backup = access(tenant, rule.backup_id, manage=True)
        allowed = set(rule.provider_scope or [])
        if (
            not team
            or not backup
            or not allowed
            or not allowed <= team_scope(tenant, team) & backup[1]
        ):
            return None
        recipients = set(
            map(
                str,
                members(tenant)
                .filter(user__roles=team)
                .values_list("user_id", flat=True),
            )
        )
        if not recipients:
            return None
        recipients.add(str(rule.backup_id))
    if not allowed or set(rule.condition["filter"].get("provider_id", [])) - allowed:
        return None
    return allowed, recipients


def require_version(rule, version):
    try:
        same = isinstance(version, str) and parse_datetime(version) == rule.updated_at
    except ValueError:
        same = False
    if not same:
        raise ValidationError("This rule has changed. Refresh before continuing.")


def assignment(tenant, actor, allowed, rule, data):
    from api.alerting import access

    fields = {"team_id", "backup_id", "provider_scope"}
    version = data.pop("version", None)
    changes = fields.intersection(data)
    if rule and (version or changes or rule.team_id):
        require_version(rule, version)
    if not changes:
        if rule and rule.team_id and "condition" in data:
            if set(data["condition"]["filter"].get("provider_id", [])) - set(
                rule.provider_scope
            ):
                raise ValidationError("Filters exceed the organisation grant.")
        return
    if not org_admin(tenant, actor):
        raise PermissionDenied()
    if changes != fields:
        raise ValidationError(
            "Choose a team, backup owner and provider scope together."
        )
    team = Role.objects.filter(pk=data["team_id"], tenant_id=tenant).first()
    backup = access(tenant, data["backup_id"], manage=True)
    scope = set(map(str, data["provider_scope"]))
    cond = data.get("condition") or rule.condition
    if (
        not team
        or not backup
        or not scope
        or not scope <= allowed & backup[1] & team_scope(tenant, team)
        or not team.users.using(MainRouter.admin_db)
        .filter(is_active=True, membership__tenant_id=tenant)
        .exists()
        or set(cond["filter"].get("provider_id", [])) - scope
    ):
        raise ValidationError(
            "Choose an active team and manager authorised for every selected provider."
        )
    if rule:
        previous = set(
            rule.provider_scope
            or rule.condition["filter"].get("provider_id", [])
            or allowed
        )
        if not scope <= previous:
            raise ValidationError("A transfer cannot widen provider access.")
    data["provider_scope"] = sorted(scope)


def snapshot(rule):
    return {
        "name": rule.name,
        "condition": rule.condition,
        "enabled": rule.enabled,
        "trigger": rule.trigger,
        "source": rule.source,
        "team_id": str(rule.team_id) if rule.team_id else None,
        "backup_id": str(rule.backup_id) if rule.backup_id else None,
        "provider_scope": rule.provider_scope,
        "effective_since": rule.effective_since.isoformat(),
        "version": rule.updated_at.isoformat(),
    }


def remember(rule, actor, action, omissions=None):
    from api.models import AlertRule

    entry = {
        **snapshot(rule),
        "actor": str(actor),
        "action": action,
        "omissions": omissions or [],
        "recipient_ids": sorted(rule.recipients),
    }
    rule.revisions = [*(rule.revisions or []), entry]
    AlertRule.objects.filter(tenant_id=rule.tenant_id, pk=rule.pk).update(
        revisions=rule.revisions
    )


def archive(rule, actor):
    rule.archived_at = timezone.now()
    rule.enabled = False
    rule.policy_changed_at = rule.archived_at
    rule.save()
    remember(rule, actor, "archive")
