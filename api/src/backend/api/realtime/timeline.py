"""Recipient-only drill-down. Scope the record before reading linked evidence."""

import time

from api import alerting
from api.models import Finding, MonitorIssue, RealtimeReceipt
from django.utils import timezone
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

from . import dispatch, journey, service


def scoped(notice):
    t = notice.tenant_id
    refs = notice.summary.get("observations", [])
    links = dispatch.observations(t).filter(
        pk__in=refs, issue__connection__provider_id__in=notice.providers
    )
    return links, MonitorIssue.objects.filter(
        tenant_id=t,
        pk__in=links.values("issue_id"),
        connection__tenant_id=t,
        connection__provider__tenant_id=t,
    ).select_related("connection__provider")


def operate(notice, user, attrs):
    t = notice.tenant_id
    links, issues = scoped(notice)
    issue = issues.select_for_update(of=("self",)).filter(pk=attrs["issue"]).first()
    if issue is None:
        raise NotFound()
    auth = alerting.access(t, user, manage=True)
    if (
        not auth
        or str(issue.connection.provider_id) not in auth[1]
        or not dispatch.entitled(issue.connection)
    ):
        raise PermissionDenied()
    if (
        not issue.opened
        or not links.filter(issue=issue, occurrence=issue.occurrence).exists()
    ):
        raise ValidationError("This occurrence is closed. Open the current alert.")
    kind = attrs["operation"]
    if kind == "acknowledge":
        issue.acknowledged_at = timezone.now()
        issue.save(update_fields=["acknowledged_at", "updated_at"])
    elif kind == "assign_to_me":
        issue.assigned_to = user
        issue.save(update_fields=["assigned_to", "updated_at"])
    else:
        if kind == "mute" and "expires_at" not in attrs:
            raise ValidationError("Choose an expiry.")
        journey.mute(
            issue,
            user,
            attrs.get("reason", ""),
            attrs.get("expires_at") if kind == "mute" else None,
        )


def view(notice, user):
    links, issues = scoped(notice)
    t = notice.tenant_id
    auth = alerting.access(t, user, manage=True)
    if not notice.summary.get("observations"):
        return {"issues": [], "state": "legacy"}
    rows = []
    for issue in issues.order_by("id"):
        c = issue.connection
        if not dispatch.entitled(c):
            raise PermissionDenied("Realtime access is unavailable.")
        events = []
        for item in issue.observations.filter(tenant_id=t).order_by(
            "-observed", "-inserted_at"
        ):
            detail = item.details
            latest = {
                "id": str(item.pk),
                "observed": item.observed.isoformat(),
                "arrived": item.inserted_at.isoformat(),
                "status": item.status,
                "source": item.source,
                "decision": item.decision,
                "occurrence": item.occurrence,
                "matched": str(item.pk) in notice.summary["observations"],
                "handoff": detail.get("handoff"),
                "complete": detail["complete"],
            }
            if item.source == "scan":
                finding = Finding.objects.filter(
                    tenant_id=t,
                    pk=item.reference,
                    scan__tenant_id=t,
                    scan__provider_id=c.provider_id,
                    check_id=issue.control,
                ).first()
                latest.update(
                    finding=str(finding.pk) if finding else None,
                    scan=str(finding.scan_id) if finding else None,
                    expired=not finding,
                )
            else:
                receipt = RealtimeReceipt.objects.filter(
                    tenant_id=t,
                    connection=c,
                    account=c.account,
                    pk=detail.get("receipt", item.reference),
                ).first()
                latest.update(
                    event=str(receipt.event) if receipt else None,
                    operation=receipt.operation if receipt else None,
                    occurred=receipt.occurred if receipt else None,
                    expired=not receipt,
                )
            events.append(latest)
        rows.append(
            {
                "id": str(issue.pk),
                "target": issue.target,
                "region": issue.region,
                "control": issue.control,
                "version": issue.version,
                "health": service.report(c, int(time.time()))["state"],
                "opened": issue.opened,
                "occurrence": issue.occurrence,
                "recheck": issue.recheck,
                "muted": journey.current_mute(issue, timezone.now()),
                "acknowledged": bool(issue.acknowledged_at),
                "assigned": bool(issue.assigned_to),
                "can_manage": bool(
                    auth
                    and str(c.provider_id) in auth[1]
                    and issue.opened
                    and any(
                        e["matched"] and e["occurrence"] == issue.occurrence
                        for e in events
                    )
                ),
                "events": events,
            }
        )
    return {
        "issues": rows,
        "state": "available"
        if rows and links.count() == len(notice.summary["observations"])
        else "expired",
    }
