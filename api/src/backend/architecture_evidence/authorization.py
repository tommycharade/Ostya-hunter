"""Recheck the scan operation against current access when background work runs."""

from api.db_router import MainRouter
from api.models import User
from api.rbac.permissions import (
    Permissions,
    get_providers,
    get_role,
    get_user_roles,
    roles_have_permissions,
)
from rest_framework.exceptions import PermissionDenied


def may_manage_scan(tenant, author, provider):
    if not provider.connected or not author:
        return False
    actor = (
        User.objects.using(MainRouter.admin_db)
        .filter(pk=author, is_active=True)
        .first()
    )
    if actor is None:
        return False
    try:
        role = get_role(actor, tenant)
        roles = get_user_roles(actor, tenant)
    except (PermissionDenied, User.DoesNotExist):
        return False
    return roles_have_permissions(roles, [Permissions.MANAGE_SCANS]) and (
        role.unlimited_visibility or get_providers(role).filter(pk=provider.pk).exists()
    )
