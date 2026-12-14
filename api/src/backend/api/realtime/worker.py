"""Bounded collection consumer, scheduled by the existing operator collector."""

import time
from datetime import UTC, datetime
from functools import lru_cache
from uuid import uuid4

from api.db_utils import rls_transaction
from api.models import MonitorIssue, RealtimeReceipt
from botocore.exceptions import BotoCoreError, ClientError

from . import dispatch, journey, reader, service
from .catalog import OPERATIONS
from .global_checks import CHECKS
from .scoped import SCOPED_CHANGES, verify_observation

DENIED = {"AccessDenied", "AccessDeniedException", "UnauthorizedOperation", "Forbidden"}
TRANSIENT = {
    "Throttling",
    "ThrottlingException",
    "RequestLimitExceeded",
    "NoSuchEntity",
    "NoSuchBucket",
    "InvalidInstanceID.NotFound",
    "ResourceNotFoundException",
}


def inspect(session, c, event, target, spec, prior=None):
    for attempt in range(3):
        try:
            status, proof = reader.read(session, c, event, spec, target, prior)
            if event.operation in SCOPED_CHANGES:
                verify_observation(
                    event.operation, c.account, event.region, [target], proof, status
                )
            return status, proof
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code")
            if code in DENIED:
                return "DENIED", {}
            if code not in TRANSIENT:
                return "UNKNOWN", {}
            if attempt == 2:
                return "DELETED" if code in {
                    "NoSuchBucket",
                    "NoSuchEntity",
                    "ResourceNotFoundException",
                } else "PENDING", {}
        except (
            BotoCoreError,
            ValueError,
            KeyError,
            AttributeError,
            TypeError,
            IndexError,
        ):
            if attempt == 2:
                return "UNKNOWN", {}
        if attempt < 2:
            time.sleep(0.15 * (2**attempt))
    return "UNKNOWN", {}


def process(c, session, pk, prior=None, *, recheck=None):
    with rls_transaction(str(c.tenant_id)):
        current = service.locked(c)
        event = RealtimeReceipt.objects.get(
            tenant_id=c.tenant_id,
            connection=current,
            account=c.account,
            epoch=service.generation(current),
            pk=pk,
        )
        if event.completed and not recheck:
            return False
    spec = OPERATIONS[event.operation]
    mode = current.policy.get("mode", "monitor")
    skip = {
        "denied": "FAILED_REQUEST",
        "activity": "ACTIVITY",
        "external": "ACTIVITY",
        "rescan": "UNKNOWN",
    }.get(event.decision)
    if mode != "monitor":
        skip = "OBSERVE" if mode == "observe" else "DISABLED"
    values = {}
    targets = (
        [recheck] if recheck else event.targets or ["activity/" + str(event.event)]
    )
    if recheck and recheck not in event.targets:
        raise ValueError("scope")
    for target in targets:
        context = (prior or {}).get(target)
        if context and (
            context.get("epoch") != event.epoch
            or context.get("region") != event.region
            or context.get("account") != c.account
            or context.get("target") != target
            or not 0 < context.get("observed", 0) < event.occurred
        ):
            context = None
        values[target] = (
            (skip, {}) if skip else inspect(session, c, event, target, spec, context)
        )
    stamp = int(time.time())
    when = datetime.now(UTC)
    with rls_transaction(str(c.tenant_id)):
        service.active(current, event.region, stamp)
        row = RealtimeReceipt.objects.select_for_update().get(
            tenant_id=c.tenant_id, connection=c, pk=pk, epoch=event.epoch
        )
        if row.completed and not recheck:
            return False
        complete = not skip and all(
            status in ("PASS", "FAIL") for status, _ in values.values()
        )
        if not recheck and complete:
            proof = (
                {k: v for k, (_, v) in values.items()}
                if event.operation in CHECKS
                else next(iter(values.values()))[1]
            )
            service.complete(
                current,
                pk,
                operation=event.operation,
                region=event.region,
                targets=event.targets,
                check=spec["check"],
                version=spec["version"],
                outcome="FAIL"
                if any(state == "FAIL" for state, _ in values.values())
                else "PASS",
                now=stamp,
                observation=proof,
            )
        elif not recheck:
            row.completed = True
            row.outcome = {
                "checked_at": stamp,
                "outcome": skip or "INCOMPLETE",
                "check": spec["check"],
                "version": spec["version"],
                "checked_targets": [],
            }
            row.save(update_fields=["completed", "outcome"])
        for target, (status, proof) in values.items():
            extra = {
                "receipt": str(pk),
                "event": str(event.event),
                "operation": event.operation,
                "occurred": event.occurred,
                "service": spec["service"],
                "transport": "queue" if event.via_queue else "history",
                "version": spec["version"],
            }
            journey.observe(
                current,
                source="realtime",
                reference=uuid4() if recheck else pk,
                region=event.region,
                target=target,
                control=spec["check"] or event.operation,
                version=spec["version"],
                observed=when,
                status=status,
                severity=severity(spec["check"]),
                metadata=extra,
            )
    return True


@lru_cache(maxsize=80)
def severity(check):
    import json
    from pathlib import Path

    import prowler

    root = Path(prowler.__file__).parent / "providers" / "aws" / "services"
    if check and not check.startswith("ostya_"):
        for path in root.glob(f"*/{check}/{check}.metadata.json"):
            return json.loads(path.read_text())["Severity"].lower()
    return "informational"


def consume(c, session, limit=50):
    with rls_transaction(str(c.tenant_id)):
        row = service.locked(c)
        if not dispatch.entitled(row):
            return 0
        keys = list(
            RealtimeReceipt.objects.filter(
                tenant_id=row.tenant_id,
                connection=row,
                completed=False,
                epoch=service.generation(row),
            )
            .order_by("inserted_at")
            .values_list("pk", flat=True)[:limit]
        )
    for key in keys:
        process(row, session, key)
    if c.policy.get("mode", "monitor") == "monitor":
        recheck_pending(row, session, limit)
    return dispatch.drain(c.tenant_id)


def recheck_pending(c, session, limit):
    """Re-read only an exact bound target. Never reissue a cloud mutation."""
    now = datetime.now(UTC)
    tasks = []
    with rls_transaction(str(c.tenant_id)):
        current = service.locked(c)
        pending = MonitorIssue.objects.filter(
            tenant_id=c.tenant_id, connection=current, recheck=True
        ).order_by("updated_at")
        # Limit actual reads, so a page of muted issues cannot permanently
        # starve later, eligible rechecks.
        for issue in pending.iterator(chunk_size=limit):
            if len(tasks) >= limit:
                break
            if journey.current_mute(issue, now):
                continue
            previous = (
                issue.observations.filter(
                    tenant_id=c.tenant_id,
                    source="realtime",
                    policy=service.generation(current),
                )
                .order_by("-inserted_at")
                .first()
            )
            if not previous or (now - previous.inserted_at).total_seconds() < 60:
                continue
            receipt = RealtimeReceipt.objects.filter(
                pk=previous.details.get("receipt"),
                tenant_id=c.tenant_id,
                account=c.account,
                connection=current,
                decision="check",
                epoch=previous.policy,
            ).first()
            if not receipt:
                continue
            for target in receipt.targets:
                if journey.canonical(
                    receipt.region, target, issue.control, current.account
                ) == (issue.region, issue.target):
                    tasks.append((receipt.pk, target))
                    break
    for pk, target in tasks:
        process(current, session, pk, recheck=target)
