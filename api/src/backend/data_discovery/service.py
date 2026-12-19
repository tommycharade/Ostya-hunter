from collections import Counter
from datetime import datetime, timedelta

from api.discovery_models import ACTIVE
from api.models import (
    ArchitectureDesignRevision,
    ArchitectureSnapshot,
    DiscoveryEvent,
    DiscoveryFinding,
    DiscoveryPolicy,
    DiscoveryRun,
    DiscoverySource,
    DiscoveryUnit,
    ResourceFindingMapping,
)
from architecture_evidence.agent_access import policy_for
from data_discovery.access import may_manage_scan
from data_discovery.contract import require, validate_manifest, validate_unit
from data_discovery.detectors import snapshot, supported
from data_discovery.operations import admit
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

PROFILE = "uk-english-pilot-v2"
PARSER = "utf8-ordinal-v2"
PUBLIC_CHECK = "s3_bucket_public_access"


def audit(source, actor, action, run=None, issue=None, **detail):
    DiscoveryEvent.objects.create(
        tenant_id=source.tenant_id,
        source=source,
        actor=actor,
        action=action,
        run=run,
        issue=issue,
        detail=detail,
    )


def clear_schedule(source, reason):
    """Caller holds a source lock and saves both pointers with the transition."""
    prior = source.schedule or source.paused_policy
    if prior and source.scope.get("managed"):
        policy = source.policies.get(tenant_id=source.tenant_id, pk=prior)
        audit(
            source,
            policy.actor,
            "SCHEDULE_CLOSED",
            revision=policy.revision,
            reason=reason,
        )
    source.paused_policy = source.schedule = None


def context(source):
    asset = source.resource
    tags = {tag.key.lower(): tag.value for tag in asset.tags.all()}
    record = {
        "asset": str(asset.pk),
        "provider": str(asset.provider_id),
        "owner": tags.get("owner", ""),
        "application": tags.get("application", ""),
        "exposure": "UNKNOWN",
        "association": "UNMATCHED",
    }
    if source.scope.get("kind") == "supabase":
        record["association"] = "APPROVED_RESOURCE"
        return record
    # This check measures public access only. A pass is not assurance of all access controls.
    posture = (
        ResourceFindingMapping.objects.filter(
            resource=asset,
            tenant_id=source.tenant_id,
            finding__tenant_id=source.tenant_id,
            finding__scan__provider_id=asset.provider_id,
            finding__check_id=PUBLIC_CHECK,
        )
        .select_related("finding")
        .order_by("-finding__inserted_at")
        .first()
    )
    if posture:
        f = posture.finding
        record["posture"] = {
            "adapter": "prowler-5.55-v1",
            "finding": str(f.id),
            "check": f.check_id,
            "at": f.inserted_at.isoformat(),
            "status": str(f.status),
            "severity": str(f.severity),
        }
        if f.inserted_at >= timezone.now() - timedelta(days=1):
            record["exposure"] = {"FAIL": "PUBLIC", "PASS": "CHECK_PASSED"}.get(
                str(f.status), "UNKNOWN"
            )
    snap = (
        ArchitectureSnapshot.objects.filter(
            tenant_id=source.tenant_id, scan__provider_id=asset.provider_id
        )
        .order_by("-inserted_at")
        .first()
    )
    if snap:
        nodes = [
            n
            for n in snap.payload["resources"]
            if n["nativeId"] == asset.uid
            and n["accountId"] == asset.provider.uid
            and n["region"] == asset.region
            and n["service"] == asset.service
        ]
        if len(nodes) == 1:
            node = nodes[0]["id"]
            record.update(
                association="VERIFIED_RESOURCE",
                node=node,
                snapshot=str(snap.id),
                scan=str(snap.scan_id),
                digest=snap.digest,
                observed=snap.inserted_at.isoformat(),
            )
            revision = (
                ArchitectureDesignRevision.objects.filter(
                    tenant_id=source.tenant_id,
                    design__provider_id=asset.provider_id,
                    design__source_snapshot_id=snap.id,
                    design__source_digest=snap.digest,
                )
                .order_by("-inserted_at")
                .first()
            )
            if revision and any(
                n["id"] == node
                and n.get("source") == nodes[0]
                and n["state"] == "observed"
                for n in revision.payload.get("graph", {}).get("resources", [])
            ):
                record.update(
                    design=str(revision.design_id),
                    design_revision=revision.number,
                    design_digest=revision.digest,
                )
    return record


def lock_for_admission(source, actor, intent):
    from data_discovery.registry import permitted

    # Service-level callers must not enqueue against a cached, pre-freeze source.
    policy_for(source.tenant_id, lock=True)
    current = DiscoverySource.objects.select_for_update().get(
        pk=source.pk, tenant_id=source.tenant_id
    )
    if (
        not permitted(current, intent)
        or current.scope != source.scope
        or current.resource_id != source.resource_id
        or not may_manage_scan(
            current.tenant_id, actor, current.resource.provider, intent
        )
    ):
        raise PermissionDenied("Discovery access or the approved scope has changed.")
    return current


@transaction.atomic
def create_policy(source, actor, settings):
    current = lock_for_admission(source, actor, "scan")
    if (
        (current.schedule and not current.scope.get("managed"))
        or settings.get("frequency")
    ) and not may_manage_scan(
        current.tenant_id, actor, current.resource.provider, "validate"
    ):
        raise PermissionDenied("Source configuration access is required.")
    if not current.validated:
        raise ValidationError("Validate this source first.")

    revision = source.policies.count() + 1
    policy = DiscoveryPolicy.objects.create(
        source=source,
        tenant_id=source.tenant_id,
        revision=revision,
        actor=actor,
        settings={
            **settings,
            **snapshot(source.tenant_id, settings),
            "profile": PROFILE,
            "parser": PARSER,
            "sample": "hmac-quarter-v1",
            "scope": source.scope,
        },
    )
    if not current.scope.get("managed"):
        source.schedule = policy.id if settings.get("frequency") else None
        source.save(update_fields=["schedule", "updated_at"])
    audit(source, actor, "POLICY_CREATED", revision=revision)
    return policy


def current_profile(policy):
    return (
        policy.settings.get("profile") == PROFILE
        and policy.settings.get("parser") == PARSER
        and supported(policy)
    )


@transaction.atomic
def create_run(
    source, actor, key, policy=None, *, intent="scan", issue=None, at=None, probe=None
):
    if (
        source.resource.tenant_id != source.tenant_id
        or source.resource.provider.tenant_id != source.tenant_id
        or (
            policy
            and (policy.tenant_id != source.tenant_id or policy.source_id != source.pk)
        )
        or (
            issue
            and (
                issue.tenant_id != source.tenant_id
                or not policy
                or issue.policy_id != policy.pk
            )
        )
    ):
        raise ValidationError("Invalid scan scope.")
    source = lock_for_admission(source, actor, intent)
    if (
        intent == "validate"
        and source.scope.get("managed")
        and (
            not probe or str(probe) != source.scope.get("runtime") or policy is not None
        )
    ):
        raise ValidationError("Confirm the access check for this runtime.")
    if intent == "validate" and source.scope.get("managed"):
        from data_discovery.onboarding import returned

        if not returned(source):
            raise ValidationError(
                "Complete the AWS console handoff before the access check."
            )
    prior = source.runs.filter(tenant_id=source.tenant_id, key=key).first()
    target = issue.pk if issue else None
    if prior:
        if (
            (
                source.scope.get("managed")
                and prior.context.get("runtime") != source.scope.get("runtime")
            )
            or str(prior.actor) != str(actor)
            or (
                prior.policy_id,
                prior.intent,
                prior.target,
            )
            != (policy.pk if policy else None, intent, target)
        ):
            raise ValidationError("Request key already in use.")
        return prior
    if source.runs.filter(state__in=ACTIVE).exists():
        raise ValidationError("This source is disabled or has an active scan.")
    if intent != "validate" and (
        not source.validated
        or not policy
        or policy.source_id != source.id
        or policy.settings["scope"] != source.scope
    ):
        raise ValidationError("Check the approved scope and validate again.")
    if policy and not current_profile(policy):
        raise ValidationError(
            "Detector version changed. Start a new scan to save a current policy."
        )
    admit(source.tenant_id, policy)
    evidence = context(source)
    if source.scope.get("managed"):
        evidence["runtime"] = source.scope["runtime"]
        if intent == "validate":
            evidence["probe_confirmed"] = True
    if (
        policy
        and source.scope["kind"] == "logs"
        and not issue
        and policy.settings.get("until")
    ):
        at = datetime.fromisoformat(policy.settings["until"])
        if at > timezone.now():
            raise ValidationError("Choose a past window.")
    if source.scope["kind"] == "logs":
        end = at or timezone.now()
        hours = policy.settings["hours"] if policy else 1
        evidence.update(
            end=int(end.timestamp() * 1000),
            start=int((end - timedelta(hours=hours)).timestamp() * 1000),
        )
        if issue:
            evidence.update({k: issue.last_run.context[k] for k in ("start", "end")})
    run = DiscoveryRun.objects.create(
        source=source,
        actor=actor,
        tenant_id=source.tenant_id,
        key=key,
        policy=policy,
        context=evidence,
        intent=intent,
        target=target,
    )
    audit(source, actor, "REQUESTED", run, issue)
    return run


def current_status(issue):
    if issue.expires and issue.expires <= timezone.now():
        return "OPEN"
    return issue.status


def review(issue, actor, action, reason, owner="", days=None):
    if action in ("EXCEPTION", "FALSE_POSITIVE") and not days:
        raise ValidationError("Choose an expiry.")
    if action == "ASSIGN":
        if not owner:
            raise ValidationError("Choose an owner.")
        issue.owner = owner
    else:
        issue.status = action
        issue.expires = (
            timezone.now() + timedelta(days=days)
            if action in ("EXCEPTION", "FALSE_POSITIVE")
            else None
        )
    issue.save()
    audit(
        issue.policy.source,
        actor,
        action,
        issue.last_run,
        issue,
        reason=reason,
        owner=owner,
        expiry=issue.expires.isoformat() if issue.expires else None,
    )


def summarize(run, attempt):
    require(attempt.run_id == run.pk and attempt.tenant_id == run.tenant_id)
    assessable = 0
    outcomes = Counter()
    matches = Counter()
    total = fields = 0
    for locator, unit in (
        DiscoveryUnit.objects.filter(attempt=attempt, tenant_id=run.tenant_id)
        .values_list("locator", "result")
        .iterator()
    ):
        require(run.policy_id and locator == unit["locator"])
        validate_unit(unit, run.source.scope, run)
        if unit["outcome"] == "FULL" and unit["fields"] and unit["bytes"]:
            assessable += 1
        outcomes[unit["outcome"]] += 1
        total += unit["bytes"]
        fields += unit["fields"]
        matches.update(hit["entity"] for hit in unit["hits"])
    return {
        "selected": sum(outcomes.values()),
        "assessable": assessable,
        "outcomes": dict(outcomes),
        "matches": dict(matches),
        "bytes": total,
        "fields": fields,
    }


def assess(run):
    policy = run.policy
    rule = policy.settings["rule"]
    if rule == "expected":
        return
    for entity in run.summary["matches"]:
        issue, new = DiscoveryFinding.objects.get_or_create(
            tenant_id=run.tenant_id,
            policy=policy,
            entity=entity,
            defaults={
                "last_run": run,
                "last_seen": run.finished,
                "owner": run.context["owner"][:160],
            },
        )
        if not new:
            issue.last_run = run
            issue.last_seen = run.finished
            if current_status(issue) not in (
                "EXCEPTION",
                "FALSE_POSITIVE",
                "INVESTIGATING",
            ):
                issue.status = "OPEN"
                issue.expires = None
            issue.save()
        audit(run.source, run.actor, "OBSERVED", run, issue)
    if run.target:
        issue = policy.issues.get(id=run.target)
        verified = (
            run.state == "COMPLETED"
            and run.coverage == "FULL"
            and run.summary["assessable"] > 0
        )
        absent = verified and issue.entity not in run.summary["matches"]
        result = (
            "CONTENT_NOT_FOUND_IN_INSPECTED_SCOPE"
            if absent
            else "STILL_PRESENT"
            if issue.entity in run.summary["matches"]
            else "INCONCLUSIVE"
        )
        if absent and current_status(issue) not in ("EXCEPTION", "FALSE_POSITIVE"):
            issue.status = "RESOLVED"
            issue.expires = None
            issue.save()
        audit(run.source, run.actor, result, run, issue)


def finish(run, attempt, success, *, publish=True):
    # Called under the same lock as result commits, only once compute is terminal.
    if run.state not in ACTIVE:
        return
    manifest = attempt.manifest or {}
    try:
        report = summarize(run, attempt)
        require(report["selected"] == run.summary.get("selected", 0))
        require(report["bytes"] == run.summary.get("bytes", 0))
        if run.policy_id:
            require(current_profile(run.policy))
            require(run.policy.source_id == run.source_id)
            require(run.policy.tenant_id == run.tenant_id)
            require(report["selected"] <= run.policy.settings["units"])
            require(report["bytes"] <= run.policy.settings["bytes"])
        if manifest:
            validate_manifest(manifest, run)
    except (KeyError, ValueError, TypeError, AttributeError):
        # Preserve the underlying records for investigation. Never publish
        # counts or findings derived from an invalid evidence set.
        manifest = {"reason": "INVALID_EVIDENCE"}
        report = {
            "selected": 0,
            "assessable": 0,
            "outcomes": {},
            "matches": {},
            "bytes": 0,
            "fields": 0,
        }
    valid = success and manifest.get("count") == report["selected"]
    reason = manifest.get("reason", "NO_MANIFEST")
    complete = valid and reason == "END"
    run.finished = timezone.now()
    run.state = (
        "CANCELLED"
        if run.state == "CANCEL_REQUESTED"
        else "COMPLETED"
        if valid
        else "FAILED"
    )
    report.update(
        usage={
            k: manifest[k]
            for k in ("calls", "elapsed", "retries", "delivered")
            if k in manifest
        },
        reason=reason,
        enumerated=complete,
        limitations=["Masked view only", "Late arrivals possible"]
        if run.source.scope["kind"] == "logs"
        else ["Rolling object reads"],
    )
    run.summary = report
    outcomes = set(report["outcomes"])
    if not publish:
        # Keep resource accounting and the audit trail without releasing a
        # verdict or per-entity counts from a revoked attempt.
        run.summary = {key: report[key] for key in ("selected", "bytes", "usage")}
        run.summary.update(reason="ACCESS_REVOKED", enumerated=False)
        run.coverage = "NONE"
    elif run.intent == "validate":
        run.source.validated = run.state == "COMPLETED" and reason == "ACCESS_OK"
        if run.source.scope.get("managed"):
            run.source.enabled = run.source.validated
            if not run.source.validated:
                clear_schedule(run.source, "CHECK_FAILED")
        run.source.actor = run.actor
        run.source.save()
        report["checks"] = manifest.get("checks", {})
        run.coverage = "NONE"
    elif not report["matches"] and (
        not report["fields"]
        or not outcomes.intersection({"FULL", "MATCH_LIMIT", "FIELD_LIMIT"})
    ):
        run.coverage = "NONE"
    elif run.state != "COMPLETED" or not complete or outcomes - {"FULL", "SAMPLED_OUT"}:
        run.coverage = "PARTIAL"
    elif report["assessable"] < report["outcomes"].get("FULL", 0):
        run.coverage = "PARTIAL"
    elif run.policy.settings["mode"] == "sample":
        run.coverage = "SAMPLED"
    else:
        run.coverage = "FULL"
    attempt.state = "COMMITTED" if run.state == "COMPLETED" else run.state
    attempt.save()
    run.save()
    if publish and run.policy_id:
        assess(run)
    audit(run.source, run.actor, run.state, run, coverage=run.coverage)
