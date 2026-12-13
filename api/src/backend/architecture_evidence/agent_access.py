"""Server-owned agent entitlements, admission ledger and revocation checks."""

import os
from hashlib import sha256

from api.db_router import MainRouter
from api.db_utils import rls_transaction
from api.models import (
    AgentEvent,
    AgentJob,
    AgentPolicy,
    AgentSource,
    Membership,
    Role,
    User,
)
from api.rbac.permissions import get_role
from architecture_evidence.contract import canonical_bytes
from architecture_evidence.remediation_transport import encode_json
from django.db.models import Sum
from django.utils import timezone
from rest_framework.exceptions import (
    NotFound,
    PermissionDenied,
    Throttled,
    ValidationError,
)

THREAT = "architecture_threat_modeller"
PATCH = "remediation_engineer"
COST = "cloud_cost_analyst"
AGENTS = (THREAT, PATCH, COST)
# Admission budget is denominated in bounded job runs, independent of AWS pricing.
MAX_LIMIT = 10000
GRANTS = ("read_roles", "run_roles", "download_roles")


def record(tenant, actor, key, event, job=None, units=0):
    AgentEvent.objects.create(
        tenant_id=tenant,
        actor_id=actor,
        agent_key=key,
        job_id=job,
        event=event,
        units=units,
    )


def policy_for(tenant, *, lock=False):
    query = AgentPolicy.objects.filter(tenant_id=tenant)
    if lock:
        query = query.select_for_update()
    return query.first()


def grants(tenant, role, key, action="read", *, policy=None):
    if str(role.tenant_id) != str(tenant) or key not in AGENTS:
        return False
    policy = policy if policy is not None else policy_for(tenant)
    if (
        not policy
        or policy.lifecycle != "active"
        or str(policy.tenant_id) != str(tenant)
    ):
        return False
    rule = policy.rules.get(key, {})
    if not rule.get("enabled") or str(role.pk) not in rule.get("read_roles", []):
        return False
    if key == COST and not role.manage_billing:
        return False
    if action == "run" and key != COST and not role.manage_scans:
        return False
    return str(role.pk) in rule.get(action + "_roles", [])


def require(tenant, user, role, key, action):
    if not grants(tenant, role, key, action):
        record(tenant, user, key, "denied")
        raise PermissionDenied("This agent is unavailable for your role.")


def configure(tenant, actor, key, attrs):
    if key not in AGENTS or set(attrs) != {*GRANTS, "enabled", "monthly_limit"}:
        raise ValidationError("Unsupported agent policy.")
    rule = {field: sorted({str(v) for v in attrs[field]}) for field in GRANTS}
    readers = set(rule["read_roles"])
    if not readers.issuperset(rule["run_roles"] + rule["download_roles"]):
        raise ValidationError("Run and download roles require read permission.")
    if readers and Role.objects.filter(tenant_id=tenant, pk__in=readers).count() != len(
        readers
    ):
        raise ValidationError("Choose roles from this organisation.")
    if (
        type(attrs["enabled"]) is not bool
        or type(attrs["monthly_limit"]) is not int
        or not 0 <= attrs["monthly_limit"] <= MAX_LIMIT
    ):
        raise ValidationError("Invalid monthly limit or status.")
    rule.update(enabled=attrs["enabled"], monthly_limit=attrs["monthly_limit"])
    policy, _ = AgentPolicy.objects.select_for_update().get_or_create(tenant_id=tenant)
    if policy.lifecycle != "active":
        raise PermissionDenied()
    policy.rules = {**policy.rules, key: rule}
    policy.save(update_fields=["rules", "updated_at"])
    record(tenant, actor, key, "policy_changed")
    return rule


def usage(tenant, key=None):
    start = timezone.now().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return (
        AgentEvent.objects.filter(
            tenant_id=tenant,
            event="admitted",
            inserted_at__gte=start,
            **({"agent_key": key} if key else {}),
        ).aggregate(total=Sum("units"))["total"]
        or 0
    )


def actor_role(tenant, user_id):
    user = (
        User.objects.using(MainRouter.admin_db)
        .filter(pk=user_id, is_active=True)
        .first()
    )
    if (
        not user
        or not Membership.objects.using(MainRouter.admin_db)
        .filter(user_id=user_id, tenant_id=tenant)
        .exists()
    ):
        raise PermissionDenied()
    return get_role(user, str(tenant))


def worker_allowed(job):
    with rls_transaction(str(job.tenant_id)):
        try:
            role = actor_role(job.tenant_id, job.author_id)
        except PermissionDenied:
            return False
        if not grants(job.tenant_id, role, job.agent_key, "run"):
            return False
        if job.agent_key == PATCH:
            return job.source_refs.get("binding_id") in visible_sources(
                job.tenant_id, role
            )
        return True


def visible_sources(tenant, role):
    if str(tenant) != str(role.tenant_id):
        return []
    return [
        str(item)
        for item in AgentSource.objects.filter(
            tenant_id=tenant,
            enabled=True,
            provider__tenant_id=tenant,
            provider__connected=True,
            read_roles__contains=[str(role.pk)],
        ).values_list("pk", flat=True)
    ]


def admit(tenant, actor, key, request_id):
    """Called inside the same transaction as job creation, before deduplication."""
    policy = policy_for(tenant, lock=True)
    role = actor_role(tenant, actor)
    if policy is None or not grants(tenant, role, key, "run", policy=policy):
        raise PermissionDenied()
    if AgentJob.objects.filter(
        tenant_id=tenant, author_id=actor, idempotency_key=request_id
    ).exists():
        return
    if (
        usage(tenant, key) >= policy.rules[key]["monthly_limit"]
        or usage(tenant) >= organisation_limit()
    ):
        raise Throttled(detail="Monthly agent run limit reached.")


def create_admitted_job(**fields):
    job = AgentJob.objects.create(**fields)
    record(job.tenant_id, job.author_id, job.agent_key, "admitted", job.pk, 1)
    return job


def artifact_bytes(job):
    if (
        not job.report_version
        or job.report_version == "null"
        or job.state not in {AgentJob.State.SUCCEEDED, AgentJob.State.PARTIAL}
        or not isinstance(job.result, dict)
    ):
        raise NotFound()
    body = (
        encode_json(job.result)
        if job.agent_key == PATCH
        else canonical_bytes(job.result)
    )
    if sha256(body).hexdigest() != job.report_digest:
        raise NotFound()
    return body


def transition(job, match, changes):
    """Commit a terminal result and its audit receipt under the admission lock."""
    if changes.get("state") in (AgentJob.State.SUCCEEDED, AgentJob.State.PARTIAL):
        policy_for(job.tenant_id, lock=True)
        if not worker_allowed(job):
            changes = {
                "state": AgentJob.State.CANCELLED,
                "failure_code": "access-revoked",
                "result": None,
            }
    written = match.update(updated_at=timezone.now(), **changes)
    if written and changes.get("state"):
        record(
            job.tenant_id, job.author_id, job.agent_key, str(changes["state"]), job.pk
        )
    return written


def organisation_limit():
    value = int(os.environ.get("OSTYA_MONTHLY_AGENT_RUN_LIMIT", "10000"))
    if not 0 <= value <= MAX_LIMIT:
        raise ValueError("Invalid organisation run ceiling")
    return value
