"""Keep deletion fail-closed until runtime work, grants and holds are clear."""

from api.discovery_models import ACTIVE
from api.models import DiscoveryAttempt, DiscoveryGrant, DiscoveryRun, DiscoverySource
from architecture_evidence.agent_access import policy_for
from data_discovery.bindings import bindings
from data_discovery.operations import controls
from data_discovery.service import audit, clear_schedule
from django.db.models import Q
from django.utils import timezone

TERMINAL = ("COMMITTED", "RETRYABLE_FAILURE", "FAILED", "CANCELLED")


def disable(sources):
    # Caller holds the organisation lock. Lock sources before their runs.
    for source in sources.select_for_update().order_by("pk"):
        DiscoveryGrant.objects.filter(
            tenant_id=source.tenant_id, source=source, state="approved"
        ).update(state="revoking", updated_at=timezone.now())
        source.enabled = source.validated = False
        clear_schedule(source, "OFFBOARDING")
        source.save(
            update_fields=[
                "enabled",
                "validated",
                "schedule",
                "paused_policy",
                "updated_at",
            ]
        )
        for run in source.runs.select_for_update().filter(state__in=ACTIVE):
            pending = run.attempts.exclude(state__in=TERMINAL).exists()
            state = "CANCEL_REQUESTED" if pending else "CANCELLED"
            if state == run.state:
                continue
            run.state = state
            if not pending:
                run.finished = timezone.now()
                run.coverage = "NONE"
            run.save()
            audit(source, run.actor, state, run, reason="OFFBOARDING")


def unsettled(sources):
    return (
        sources.filter(
            Q(enabled=True)
            | Q(validated=True)
            | Q(schedule__isnull=False)
            | Q(paused_policy__isnull=False)
        ).exists()
        or DiscoveryRun.objects.filter(source__in=sources, state__in=ACTIVE).exists()
        or DiscoveryAttempt.objects.filter(run__source__in=sources)
        .exclude(state__in=TERMINAL)
        .exists()
    )


def drained(tenant, sources=None):
    organisation = sources is None
    if organisation:
        sources = DiscoverySource.objects.filter(tenant_id=tenant)
    if (
        controls(tenant)["hold"]
        or unsettled(sources)
        or sources.filter(grant_pending=True).exists()
    ):
        return False
    for uid, binding in bindings().items():
        if binding["tenant"] == str(tenant) and (
            organisation or sources.filter(binding=uid).exists()
        ):
            return False
    return True


def provider_ready(tenant, provider):
    policy_for(tenant, lock=True)
    sources = DiscoverySource.objects.filter(
        tenant_id=tenant, resource__provider_id=provider
    )
    return not sources.exists() or drained(tenant, sources)


def retired_binding(tenant, uid, action):
    """Operator-only recovery without an authentication key or customer role."""
    from architecture_evidence.agent_access import record
    from django.core.management.base import CommandError

    policy_for(tenant, lock=True)
    selected = DiscoverySource.objects.filter(tenant_id=tenant, binding=uid)
    source = selected.select_for_update().get()
    if action == "retire":
        disable(selected)
        record(tenant, None, "platform", "discovery_retired")
        return
    if source.enabled or source.schedule or source.validated:
        raise CommandError("Retire the binding before recovery.")
    if action == "confirm-revoked":
        if (
            source.scope.get("managed")
            or DiscoveryGrant.objects.filter(tenant_id=tenant, source=source)
            .exclude(state="historical")
            .exists()
        ):
            raise CommandError(
                "Managed grants require evidence from discovery_runtime."
            )
        if unsettled(selected) or uid in bindings():
            raise CommandError("Removal or stop confirmation is outstanding.")
        grants = DiscoveryGrant.objects.filter(tenant_id=tenant, source=source)
        if grants.filter(state="approved").exists():
            raise CommandError("Retire the grant first.")
        grants.filter(state="revoking").update(
            state="revoked", updated_at=timezone.now()
        )
        source.grant_pending = False
        source.save(update_fields=["grant_pending", "updated_at"])
        record(tenant, None, "platform", "discovery_revoked")
        return
    run = source.runs.filter(state="CANCEL_REQUESTED").first()
    if not run:
        raise CommandError("No outstanding stop request.")
    attempt = run.attempts.exclude(state__in=TERMINAL).get()
    runtime = attempt.runtime
    keys = {"region", "definition", "cluster", "digest"}
    if set(runtime) != keys or not all(runtime.values()):
        raise CommandError(
            "Restore the original approved binding to confirm termination."
        )
    return {**runtime, "tenant": str(tenant), "drain": True}
