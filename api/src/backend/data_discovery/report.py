from datetime import timedelta

from api.models import DiscoveryEvent, DiscoveryFinding, DiscoveryPolicy
from data_discovery.service import current_status
from django.db.models import Prefetch
from django.utils import timezone


def policy_data(policy):
    return dict(
        id=str(policy.id),
        revision=policy.revision,
        at=policy.inserted_at.isoformat(),
        **policy.settings,
    )


def run_data(run):
    return {
        "id": str(run.id),
        "detector_labels": run.policy.settings.get("detector_labels", {})
        if run.policy_id
        else {},
        "revision": run.policy.revision if run.policy_id else None,
        "stale": bool(
            run.finished and run.finished < timezone.now() - timedelta(days=1)
        ),
        "intent": run.intent,
        "state": run.state,
        "coverage": run.coverage,
        "summary": run.summary,
        "context": run.context,
        "at": run.inserted_at.isoformat(),
        "finished": run.finished.isoformat() if run.finished else None,
    }


def issue_data(issue):
    return {
        "id": str(issue.id),
        "entity": issue.entity,
        "owner": issue.owner,
        "status": current_status(issue),
        "expires": issue.expires.isoformat() if issue.expires else None,
        "first": issue.inserted_at.isoformat(),
        "last": issue.last_seen.isoformat(),
        "run": run_data(issue.last_run),
        "rule": issue.policy.settings["rule"],
        "history": [
            dict(
                action=e.action,
                at=e.inserted_at.isoformat(),
                actor=str(e.actor),
                run=str(e.run_id),
                **e.detail,
            )
            for e in issue.recent_events
        ],
    }


def report(source):
    runs = source.runs.select_related("policy").order_by("-inserted_at")
    issues = (
        DiscoveryFinding.objects.filter(
            policy__source=source, tenant_id=source.tenant_id
        )
        .select_related("policy", "last_run__policy")
        .prefetch_related(
            Prefetch(
                "events",
                queryset=DiscoveryEvent.objects.filter(
                    tenant_id=source.tenant_id
                ).order_by("-inserted_at")[:20],
                to_attr="recent_events",
            )
        )
        .order_by("-last_seen")
    )
    policies = DiscoveryPolicy.objects.filter(source=source).order_by("-revision")
    latest = runs.exclude(intent="validate").filter(finished__isnull=False).first()
    return {
        "asset": str(source.resource_id),
        "provider": str(source.resource.provider_id),
        "alias": source.resource.provider.alias,
        "scheduled": str(source.schedule) if source.schedule else None,
        "latest": run_data(latest) if latest else None,
        "runs": [run_data(r) for r in runs[:50]],
        "issues": [issue_data(i) for i in issues[:100]],
        "policies": [policy_data(p) for p in policies[:50]],
        "truncated": runs.count() > 50 or policies.count() > 50 or issues.count() > 100,
    }
