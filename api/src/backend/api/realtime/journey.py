"""Transactional identity and state machine shared by scans and Realtime."""

import hashlib
import json
import re

from api.db_utils import rls_transaction
from api.models import (
    Finding,
    MonitorIssue,
    MonitorMute,
    MonitorObservation,
    MuteRule,
    RealtimeConnection,
    Scan,
    StateChoices,
)
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import PermissionDenied, ValidationError

from . import service
from .catalog import OPERATIONS


def canonical(region, target, control, account):
    if not isinstance(target, str) or not target.strip() or len(target) > 2048:
        raise ValueError("missing_target")
    if control.startswith("s3_bucket_"):
        name = target.removeprefix("arn:aws:s3:::")
        if re.fullmatch("[a-z0-9.-]{3,63}", name):
            target = "arn:aws:s3:::" + name
    if (
        control == "ec2_ebs_default_encryption"
        and target == f"arn:aws:ec2:{region}:{account}:volume"
    ):
        target = account
    if control.startswith("iam_") or control.startswith("ostya_iam_"):
        region = "global"
    if control == "ec2_instance_public_ip" and re.fullmatch("i-[a-f0-9]+", target):
        target = f"arn:aws:ec2:{region}:{account}:instance/{target}"
    return region, target


def identity(c, region, target, control, version):
    return hashlib.sha256(
        json.dumps(
            [str(c.pk), str(c.binding), c.account, region, target, control, version]
        ).encode()
    ).hexdigest()


def current_mute(issue, now):
    t = issue.tenant_id
    manual = issue.mutes.filter(
        tenant_id=t, cleared_at=None, expires_at__gt=now
    ).exists()
    if manual:
        return True
    # Honour existing scan mutes as well as issue-level mutes. A newer scan
    # replaces the previous finding state only for this exact identity.
    ref = (
        issue.observations.filter(tenant_id=t, source="scan")
        .order_by("-observed", "-inserted_at")
        .values_list("reference", flat=True)
        .first()
    )
    if ref:
        row = (
            Finding.objects.filter(
                tenant_id=t,
                pk=ref,
                scan__tenant_id=t,
                scan__provider_id=issue.connection.provider_id,
            )
            .values("uid", "muted")
            .first()
        )
        if row and (
            row["muted"]
            or MuteRule.objects.filter(
                tenant_id=t, enabled=True, finding_uids__contains=[row["uid"]]
            ).exists()
        ):
            return True
    return False


def mute(issue, actor, reason, until):
    from api.alerting import access

    t = issue.tenant_id
    member = access(t, actor, manage=True)
    if not member or str(issue.connection.provider_id) not in member[1]:
        raise PermissionDenied()
    now = timezone.now()
    issue = MonitorIssue.objects.select_for_update().get(pk=issue.pk, tenant_id=t)
    if until is not None and (
        not reason.strip()
        or len(reason) > 500
        or timezone.is_naive(until)
        or until <= now
    ):
        raise ValidationError("Supply a reason and future expiry.")
    issue.mutes.filter(tenant_id=t, cleared_at=None, expires_at__gt=now).update(
        cleared_by=actor, cleared_at=now
    )
    if until is not None:
        MonitorMute.objects.create(
            tenant_id=t,
            issue=issue,
            actor=actor,
            reason=reason.strip(),
            expires_at=until,
        )
    issue.recheck = True
    issue.save(update_fields=["recheck", "updated_at"])


def observe(
    c,
    *,
    source,
    reference,
    region,
    target,
    control,
    version,
    observed,
    status,
    severity,
    muted=False,
    metadata=None,
):
    if source not in ("realtime", "scan") or status not in (
        "PASS",
        "FAIL",
        "DENIED",
        "UNKNOWN",
        "PENDING",
        "DELETED",
        "UNSUPPORTED",
        "FAILED_REQUEST",
        "ACTIVITY",
        "DISABLED",
        "OBSERVE",
    ):
        raise ValueError("invalid_observation")
    if timezone.is_naive(observed) or not region or not control or not version:
        raise ValueError("incomplete_identity")
    region, target = canonical(region, target, control, c.account)
    t = c.tenant_id
    now = timezone.now()
    with rls_transaction(str(t)):
        current = service.locked(c)
        policy = service.generation(current)
        key = identity(current, region, target, control, version)
        issue, _ = MonitorIssue.objects.select_for_update().get_or_create(
            tenant_id=t,
            connection=current,
            identity=key,
            defaults={
                "region": region,
                "target": target,
                "control": control,
                "version": version,
            },
        )
        existing = issue.observations.filter(
            tenant_id=t, reference=reference, source=source
        ).first()
        if existing:
            return existing
        prev = issue.last_observed
        complete = status in ("PASS", "FAIL")
        conflict = (
            prev
            and observed == prev
            and complete
            and issue.opened != (status == "FAIL")
        )
        uncertain = (metadata or {}).get("interval_end")
        overlap = bool(
            prev
            and uncertain
            and observed <= prev
            and prev.timestamp() < uncertain
            and issue.opened != (status == "FAIL")
        )
        if observed > now or conflict or overlap:
            decision = "recheck"
            issue.recheck = True
        elif prev and observed < prev:
            decision = "late"
        elif not complete:
            decision = status.lower()
            if status not in ("ACTIVITY", "FAILED_REQUEST", "OBSERVE", "DISABLED"):
                issue.recheck = True
        elif prev and observed == prev:
            decision = "repeated"
        else:
            if status == "FAIL":
                if not issue.opened:
                    issue.occurrence += 1
                    issue.acknowledged_at = None
                    issue.assigned_to = None
                    decision = "opened"
                else:
                    decision = "confirmed"
                issue.opened = True
            else:
                decision = "resolved" if issue.opened else "clear"
                issue.opened = False
            issue.last_observed = observed
            issue.recheck = False
        data = {**(metadata or {}), "severity": severity, "complete": complete}
        item = MonitorObservation.objects.create(
            tenant_id=t,
            issue=issue,
            source=source,
            reference=reference,
            observed=observed,
            status=status,
            occurrence=issue.occurrence,
            decision=decision,
            policy=policy,
            details=data,
        )
        if muted or current_mute(issue, now):
            item.decision = "muted"
            issue.recheck = True
        elif current.policy.get("mode", "monitor") != "monitor":
            item.decision = "observe_only"
        if (
            item.decision not in ("confirmed", "repeated", "opened")
            or not issue.opened
            or issue.recheck
        ):
            item.routed_at = now
        item.save(update_fields=["decision", "routed_at"])
        issue.save()
        return item


def scan_time(row):
    raw = row.raw_result or {}
    stamp = raw.get("time_dt") if isinstance(raw, dict) else None
    if stamp:
        try:
            when = parse_datetime(stamp)
            if (
                when
                and timezone.is_aware(when)
                and row.scan.started_at
                and row.scan.started_at <= when <= row.scan.completed_at
            ):
                return when
        except (ValueError, TypeError):
            # Malformed provider timestamps fall back to the scan start below.
            pass
    return row.scan.started_at


def ingest_scan(tenant, sid):
    with rls_transaction(str(tenant)):
        scan = Scan.objects.filter(
            pk=sid,
            tenant_id=tenant,
            provider__tenant_id=tenant,
            state=StateChoices.COMPLETED,
            completed_at__isnull=False,
        ).first()
        if not scan:
            return
        c = RealtimeConnection.objects.filter(
            tenant_id=tenant,
            provider_id=scan.provider_id,
            provider__connected=True,
            account=scan.provider.uid,
            policy__entitled=True,
        ).first()
        if not c or not c.inventory.get("regions"):
            return
        c = service.locked(c)
        # A completed scan is immutable. Keep a bounded replay cache on this
        # binding, with the durable uniqueness constraint as the last defence.
        prior = c.inventory.get("ingested_scans", [])
        if str(sid) in prior:
            return
        controls = {v["check"]: v for v in OPERATIONS.values() if v["check"]}
        rows = (
            Finding.objects.filter(tenant_id=tenant, scan=scan, check_id__in=controls)
            .select_related("scan")
            .prefetch_related("resources")
        )
        for row in rows.iterator(chunk_size=100):
            stamp = scan_time(row)
            trusted = (
                stamp
                and stamp <= scan.completed_at
                and row.status in ("FAIL", "PASS")
                and not re.search(
                    "access.?denied|unauthori[zs]ed", row.status_extended or "", re.I
                )
            )
            for resource in row.resources.all():
                if (
                    resource.tenant_id != c.tenant_id
                    or resource.provider_id != c.provider_id
                ):
                    continue
                if (
                    resource.region not in c.inventory["regions"]
                    and resource.region != "global"
                ):
                    continue
                spec = controls[row.check_id]
                observe(
                    c,
                    source="scan",
                    reference=row.pk,
                    region=resource.region,
                    target=resource.uid,
                    control=row.check_id,
                    version=str(
                        (row.check_metadata or {}).get("version") or spec["version"]
                    ),
                    observed=stamp or scan.completed_at,
                    status=row.status if trusted else "UNKNOWN",
                    severity=row.severity,
                    muted=row.muted,
                    metadata={
                        "scan": str(scan.pk),
                        "interval_end": scan.completed_at.timestamp()
                        if stamp == scan.started_at
                        else None,
                        "delta": row.delta,
                        "categories": row.categories or [],
                        "service": resource.service,
                        "type": resource.type,
                        "group": row.resource_groups,
                    },
                )

        c.inventory["ingested_scans"] = [*prior[-255:], str(sid)]
        c.save(update_fields=["inventory", "updated_at"])
