"""Discovery grants apply only to the platform's current provider visibility role."""

from api.models import AgentPolicy, Provider, Role
from api.rbac.permissions import get_providers
from architecture_evidence.agent_access import actor_role, policy_for, record
from rest_framework.exceptions import PermissionDenied, ValidationError

ACTIONS = ("read", "configure", "scan", "evidence", "review", "export")


def capabilities(policy, role):
    if not policy or policy.lifecycle != "active" or policy.tenant_id != role.tenant_id:
        return []
    rules = policy.discovery
    if rules.get("enabled") is not True:
        return []
    allowed = {
        "read": True,
        "configure": role.manage_providers and role.manage_scans,
        "scan": role.manage_scans,
        "evidence": role.manage_scans,
        "review": role.manage_account,
        "export": True,
    }
    rights = [
        key for key in ACTIONS if allowed[key] and str(role.pk) in rules.get(key, [])
    ]
    return rights if "read" in rights else []


def require_access(tenant, user, action, *, lock=False):
    policy = policy_for(tenant, lock=lock)
    role = actor_role(tenant, user)
    if action not in capabilities(policy, role):
        raise PermissionDenied("Discovery is unavailable for this role.")
    return role


def may_manage_scan(tenant, author, provider, intent="scan"):
    if (
        not author
        or not provider.connected
        or provider.is_deleted
        or str(provider.tenant_id) != str(tenant)
    ):
        return False
    try:
        action = "configure" if intent == "validate" else "scan"
        role = require_access(tenant, author, action)
        if intent == "scheduled":
            require_access(tenant, author, "configure")
        visible = (
            Provider.objects.filter(tenant_id=tenant)
            if role.unlimited_visibility
            else get_providers(role)
        )
        return visible.filter(pk=provider.pk, connected=True).exists()
    except PermissionDenied:
        return False


def configure(tenant, user, attrs):
    if not actor_role(tenant, user).manage_account:
        raise PermissionDenied()
    if set(attrs) != {"enabled", *ACTIONS} or type(attrs["enabled"]) is not bool:
        raise ValidationError("Invalid Discovery permissions.")
    rule = {key: sorted({str(uid) for uid in attrs[key]}) for key in ACTIONS}
    readers = set(rule["read"])
    if any(not readers.issuperset(ids) for ids in rule.values()):
        raise ValidationError("Every grant requires metadata read access.")
    if Role.objects.filter(tenant_id=tenant, pk__in=readers).count() != len(readers):
        raise ValidationError("Choose roles from this organisation.")
    policy, _ = AgentPolicy.objects.select_for_update().get_or_create(tenant_id=tenant)
    if policy.lifecycle != "active":
        raise PermissionDenied()
    policy.discovery = {"enabled": attrs["enabled"], **rule}
    policy.save(update_fields=["discovery", "updated_at"])
    record(tenant, user, "platform", "discovery_policy_changed")
    return policy
