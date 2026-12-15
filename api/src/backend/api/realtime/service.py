"""Trusted worker entry points for AWS event collection and scoped evidence."""

import hashlib
import json
import time
from uuid import UUID

from api.db_utils import rls_transaction
from api.models import (
    Provider,
    RealtimeAttempt,
    RealtimeConnection,
    RealtimeReceipt,
    RealtimeWindow,
)
from django.db import connection, transaction

from .catalog import GLOBAL, OPERATIONS, classify, envelope
from .coverage import DAY, HEARTBEAT, discovery, epoch, matrix, merge_gap, recover
from .global_checks import CHECKS, assess
from .scoped import SCOPED_CHANGES, verify_observation

# Only constant codes may leave the parser. Never persist exception text.
_DIAGNOSTICS = frozenset(
    {
        "detail_account",
        "detail_region",
        "envelope",
        "origin",
        "schema",
        "unclassified",
        "source",
        "scope",
        "response",
        "lookup_origin",
        "size",
    }
)


def onboard(tenant, provider_id, account, binding, policy):
    with rls_transaction(str(tenant)):
        provider = Provider.objects.select_for_update().get(
            tenant_id=tenant,
            pk=provider_id,
            uid=account,
            provider="aws",
            connected=True,
        )
        c, _ = RealtimeConnection.objects.select_for_update().get_or_create(
            tenant_id=tenant,
            provider=provider,
            defaults={"account": account, "binding": UUID(str(binding))},
        )
        if (
            c.account != account
            or c.binding != UUID(str(binding))
            or c.partition != "aws"
        ):
            raise ValueError("binding_mismatch")
        if c.policy != policy:
            c.policy = policy
            c.feeds = {}
            c.inventory = {
                **c.inventory,
                "revision": c.inventory.get("revision", 0) + 1,
            }
            c.save()
        return c


def locked(c):
    current = RealtimeConnection.objects.select_for_update(of=("self",)).get(
        tenant_id=c.tenant_id,
        pk=c.pk,
        provider_id=c.provider_id,
        provider__tenant_id=c.tenant_id,
        provider__uid=c.account,
        provider__provider="aws",
        provider__connected=True,
        binding=c.binding,
        account=c.account,
        partition="aws",
    )
    if current.policy != c.policy or current.inventory.get(
        "revision"
    ) != c.inventory.get("revision"):
        raise ValueError("stale_worker")
    return current


def refresh(c, identity, regions, now, error=None):
    with rls_transaction(str(c.tenant_id)):
        row = locked(c)
        try:
            if error:
                raise ValueError
            inventory = discovery(
                row.inventory, row.account, row.partition, identity, regions, now
            )
            if row.inventory.get("unclassified"):
                inventory["unclassified"] = row.inventory["unclassified"]
            if inventory["revision"] != row.inventory.get(
                "revision"
            ) or row.inventory.get("error"):
                row.feeds = {}
                if row.inventory.get("error"):
                    inventory["revision"] += 1
                    inventory["changed"] = now
            elif row.inventory.get("ingested_scans"):
                inventory["ingested_scans"] = row.inventory["ingested_scans"]
        except (ValueError, KeyError, TypeError):
            inventory = {
                **row.inventory,
                "error": error or "Account or inventory mismatch",
            }
            row.feeds = {}
        row.inventory = inventory
        row.save()
        return row


def scope_key(c):
    return f"{c.tenant_id}/{c.provider_id}/{c.pk}/{c.binding}"


def generation(c):
    return epoch(c.inventory, scope_key(c), c.policy)


def active(c, region, now):
    current = locked(c)
    if (
        current.inventory.get("account") != c.account
        or current.inventory.get("partition") != c.partition
        or current.inventory.get("error")
        or region not in current.inventory.get("regions", [])
        or not 0 <= now - current.inventory.get("success", 0) < DAY
    ):
        raise ValueError("inactive_region")
    return current


def probe_digest(request_id, role):
    return hashlib.sha256(json.dumps([request_id, role]).encode()).hexdigest()


def expect_probe(c, region, request_id, role, now):
    """Keep a bounded window for the reader sessions this collector actually issued."""
    if not request_id or not role:
        raise ValueError("missing_probe_identity")
    with rls_transaction(str(c.tenant_id)):
        row = active(c, region, now)
        feed = row.feeds.setdefault(region, {})
        if feed.get("epoch") not in (None, generation(row)):
            feed = row.feeds[region] = {}
        feed["epoch"] = generation(row)
        pending = {
            key: stamp
            for key, stamp in feed.get("pending", {}).items()
            if 0 <= now - stamp < HEARTBEAT
        }
        pending[probe_digest(request_id, role)] = now
        feed["pending"] = dict(sorted(pending.items(), key=lambda item: item[1])[-64:])
        feed.setdefault("watch_since", now)
        row.save(update_fields=["feeds", "updated_at"])


def confirm_probe(row, region, data, receipt, now):
    """Only a successful, bound STS response delivered on SQS proves this route."""
    feed = row.feeds.get(region, {})
    if (
        receipt.decision != "activity"
        or receipt.operation != "AssumeRole"
        or not receipt.via_queue
        or receipt.epoch != generation(row)
        or feed.get("epoch") != receipt.epoch
    ):
        return
    detail = json.loads(data)["detail"]
    arn = detail["responseElements"]["assumedRoleUser"]["arn"]
    pending = feed.get("pending", {})
    key = probe_digest(detail.get("requestID"), arn)
    issued = pending.get(key)
    if (
        issued is None
        or not 0 <= now - issued < HEARTBEAT
        or not issued - 5 <= receipt.occurred <= now + 5
    ):
        return
    del pending[key]
    feed["probe_at"] = max(issued, feed.get("probe_at", 0))
    row.save(update_fields=["feeds", "updated_at"])


def feed_status(c, region, now, status):
    with rls_transaction(str(c.tenant_id)):
        row = active(c, region, now)
        previous = row.feeds.get(region, {})
        if any(key in status for key in ("probe_at", "pending", "watch_since")):
            raise ValueError("probe_requires_queue")
        if previous.get("epoch") not in (None, generation(row)):
            previous = {}
        row.feeds[region] = {**previous, **status, "epoch": generation(row)}
        if status.get("healthy") is False:
            row.feeds[region].pop("probe_at", None)
            row.feeds[region].pop("pending", None)
        if previous.get("gap"):
            row.feeds[region]["gap"] = merge_gap(
                previous["gap"], status.get("gap") or previous["gap"]
            )
        row.save(update_fields=["feeds", "updated_at"])


def receive(c, region, source, data, now, ack=None):
    """Never acknowledge inside an uncommitted outer transaction."""
    if source not in ("queue", "lookup"):
        raise ValueError("transport")
    if ack and connection.in_atomic_block:
        raise RuntimeError("outer_transaction")
    receipt = None
    created = False
    issue = ""
    transit = False
    with rls_transaction(str(c.tenant_id)):
        row = active(c, region, now)
        try:
            if source == "queue":
                event = envelope(data, c.account, region, now)
            else:
                raw = json.loads(data["CloudTrailEvent"])
                event = classify(raw, c.account, region, now)
                if (
                    data.get("EventId") != event["id"]
                    or data.get("EventName") != event["operation"]
                ):
                    raise ValueError("lookup_origin")
        except (
            ValueError,
            TypeError,
            KeyError,
            AttributeError,
            RecursionError,
            OverflowError,
        ) as exc:
            code = str(exc) if type(exc) is ValueError else ""
            issue = code if code in _DIAGNOSTICS else "invalid_or_misrouted"
        if not issue and event["decision"] == "transit":
            if event["region"] not in row.inventory["regions"]:
                issue = "detail_region"
            else:
                transit = True
        if not issue and not transit:
            details = {
                k: event[k]
                for k in ("operation", "occurred", "region", "decision", "targets")
            }
            receipt, created = RealtimeReceipt.objects.get_or_create(
                tenant_id=row.tenant_id,
                connection=row,
                account=row.account,
                event=event["id"],
                defaults={
                    **details,
                    "epoch": generation(row),
                    "via_queue": source == "queue",
                },
            )
            if event["decision"] == "rescan":
                row.feeds[region] = {
                    **row.feeds.get(region, {}),
                    "gap": merge_gap(
                        row.feeds.get(region, {}).get("gap"), [event["occurred"], now]
                    ),
                }
                row.save(update_fields=["feeds", "updated_at"])
            if any(getattr(receipt, k) != v for k, v in details.items()):
                receipt = None
                issue = "conflicting_replay"
            elif (
                not created
                and source == "queue"
                and not receipt.via_queue
                and receipt.epoch == generation(row)
            ):
                receipt.via_queue = True
                receipt.save(update_fields=["via_queue"])
            if receipt and source == "queue":
                confirm_probe(row, region, data, receipt, now)
        if issue:
            row.feeds[region] = {
                **row.feeds.get(region, {}),
                "gap": merge_gap(row.feeds.get(region, {}).get("gap"), [now, now]),
                "error": "Quarantined event",
            }
            row.save(update_fields=["feeds", "updated_at"])
        RealtimeAttempt.objects.create(
            tenant_id=row.tenant_id,
            connection=row,
            region=region,
            receipt=receipt,
            transport=source,
            status="quarantined"
            if issue
            else "transit"
            if transit
            else "accepted"
            if created
            else "duplicate",
            diagnostic=issue or ("global_sts" if transit else ""),
        )
    if ack:
        ack()
    return receipt


def complete(
    c,
    receipt_id,
    *,
    operation,
    region,
    targets,
    check,
    version,
    outcome,
    now,
    observation=None,
):
    """Only the trusted scoped check worker may record a terminal outcome."""
    with rls_transaction(str(c.tenant_id)):
        row = active(c, region, now)
        event = RealtimeReceipt.objects.select_for_update().get(
            pk=receipt_id,
            tenant_id=row.tenant_id,
            connection=row,
            account=row.account,
            epoch=generation(row),
            region=region,
            operation=operation,
        )
        spec = OPERATIONS[operation]
        if event.completed:
            return False
        if (
            event.decision != "check"
            or not event.targets
            or set(event.targets) != set(targets)
            or spec["check"] != check
            or spec["version"] != version
            or outcome not in ("PASS", "FAIL")
            or now < event.occurred
        ):
            raise ValueError("unproved_scope")
        if operation in CHECKS:
            if not isinstance(observation, dict) or set(observation) != set(
                event.targets
            ):
                raise ValueError("unproved_resource")
            outcomes = [
                assess(operation, row.account, target, observation[target])
                for target in event.targets
            ]
            if outcome != ("FAIL" if "FAIL" in outcomes else "PASS"):
                raise ValueError("unproved_resource")
        if operation in SCOPED_CHANGES:
            verify_observation(
                operation, row.account, region, event.targets, observation, outcome
            )
        event.outcome = {
            "check": check,
            "version": version,
            "checked_targets": event.targets,
            "checked_at": now,
            "outcome": outcome,
        }
        event.completed = True
        event.save(update_fields=["completed", "outcome"])
        return True


def report(c, now):
    proofs = []
    if c.inventory.get("regions") and (
        c.inventory["account"] != c.account or c.inventory["partition"] != c.partition
    ):
        return matrix({"error": "Inventory identity mismatch"}, {}, [], now)
    return matrix(
        c.inventory, c.feeds, proofs, now, binding=scope_key(c), policy=c.policy
    )


def limited_lookup(account, region, fn):
    # One shared slot per AWS account/region across processes and tenants.
    key = int.from_bytes(
        hashlib.sha256(f"ostya/history/{account}/{region}".encode()).digest()[:8],
        "big",
        signed=True,
    )
    with transaction.atomic(), connection.cursor() as cur:
        cur.execute("SELECT pg_try_advisory_xact_lock(%s)", [key])
        if not cur.fetchone()[0]:
            raise RuntimeError("busy")
        try:
            return fn()
        finally:
            time.sleep(0.55)


def repair(c, region, now, lookup, limit=2, data_events=False):
    with rls_transaction(str(c.tenant_id)):
        row = active(c, region, now)
        w, _ = RealtimeWindow.objects.get_or_create(
            tenant_id=c.tenant_id, connection=row, region=region, epoch=generation(row)
        )
        version = w.version
        cursor = w.cursor
        last = row.feeds.get(region, {}).get("last_healthy")
        if not cursor and last:
            cursor = {"through": last}

    def checkpoint(state):
        nonlocal version
        with rls_transaction(str(c.tenant_id)):
            row = active(c, region, now)
            if not RealtimeWindow.objects.filter(
                pk=w.pk, tenant_id=row.tenant_id, connection=row, version=version
            ).update(cursor=state, version=version + 1):
                raise ValueError("cursor_advanced")
            version += 1
            feed = row.feeds.get(region, {})
            for key in ("through", "history"):
                if key in state:
                    feed[key] = state[key]
            if state.get("gap"):
                feed["gap"] = merge_gap(feed.get("gap"), state["gap"])
            feed["error"] = state.get("error")
            row.feeds[region] = feed
            row.save(update_fields=["feeds", "updated_at"])

    def accept(record):
        if (
            isinstance(record, dict)
            and isinstance(record.get("EventName"), str)
            and record["EventName"] not in OPERATIONS
        ):
            try:
                raw = json.loads(record["CloudTrailEvent"])
                if (
                    raw["eventName"] != record["EventName"]
                    or raw["eventID"] != record["EventId"]
                    or raw["awsRegion"] != region
                    or raw["recipientAccountId"] != c.account
                ):
                    raise ValueError
                service = raw["eventSource"].split(".")[0]
                if (
                    service
                    in {
                        *GLOBAL,
                        "wafv2",
                        "globalaccelerator",
                        "networkmanager",
                        "shield",
                        "support",
                        "billing",
                        "account",
                    }
                    and str(raw.get("readOnly", "")).lower() != "true"
                ):
                    with rls_transaction(str(c.tenant_id)):
                        row = active(c, region, now)
                        row.inventory["unclassified"] = sorted(
                            set(row.inventory.get("unclassified", [])) | {service}
                        )
                        row.save(update_fields=["inventory", "updated_at"])
                return True
            except (KeyError, ValueError, TypeError, AttributeError, RecursionError):
                pass
        return receive(c, region, "lookup", record, now) is not None

    return recover(
        cursor,
        now,
        limit,
        lambda *a: limited_lookup(c.account, region, lambda: lookup(*a)),
        accept,
        checkpoint,
        data_events=data_events,
    )


def verified_rescan_result(item):
    """An enumerated empty target set cannot certify an account-wide control."""
    result = item.get("outcome")
    if "targets" not in item and "failures" not in item:
        return result in ("PASS", "FAIL")
    count = item.get("targets")
    failures = item.get("failures")
    if (
        type(count) is not int
        or type(failures) is not int
        or not 0 <= failures <= count
    ):
        return False
    if count:
        return result == ("FAIL" if failures else "PASS")
    return result == "EMPTY" and item.get("check") not in {
        "cloudtrail_multi_region_enabled_logging_management_events",
        "config_recorder_all_regions_enabled",
        "s3_account_level_public_access_blocks",
        "ec2_ebs_default_encryption",
    }


def resolve_gap(c, region, interval, now, observations):
    """Close only an unchanged gap on fresh, complete regional reinspection.

    Internal worker only. Never manufacture queue evidence from a rescan.
    """
    from .catalog import expected

    with rls_transaction(str(c.tenant_id)):
        row = active(c, region, now)
        feed = row.feeds.get(region, {})
        epoch_id = generation(row)
        if (
            not interval
            or feed.get("gap") != interval
            or not feed.get("healthy")
            or feed.get("epoch") != epoch_id
            or feed.get("recovering")
            or not observations
            or feed.get("observed", 0) < interval[1]
        ):
            raise ValueError("stale_gap")
        window = (
            RealtimeWindow.objects.select_for_update()
            .filter(
                tenant_id=row.tenant_id, connection=row, region=region, epoch=epoch_id
            )
            .first()
        )
        if window and (window.cursor.get("token") or window.cursor.get("error")):
            raise ValueError("history_incomplete")
        required = {
            (OPERATIONS[n]["check"], OPERATIONS[n]["version"])
            for n in expected(region)
            if OPERATIONS[n]["decision"] == "check"
        }
        seen = set()
        for item in observations:
            if (
                item.get("epoch") != epoch_id
                or item.get("account") != row.account
                or item.get("region") != region
                or item.get("scope") != "region"
                or not interval[1]
                < item.get("started", 0)
                <= item.get("checked", 0)
                <= now
                or now - item["started"] >= DAY
                or not verified_rescan_result(item)
                or item.get("complete") is not True
            ):
                raise ValueError("incomplete_rescan")
            seen.add((item.get("check"), item.get("version")))
        if seen != required:
            raise ValueError("incomplete_rescan")
        if window and window.cursor.get("gap"):
            window.cursor.pop("gap")
            window.version += 1
            window.save(update_fields=["version", "cursor"])
        feed["rescan"] = {
            "through": now,
            "interval": interval,
            "controls": len(seen),
            "results": {
                item["check"]: {
                    key: item[key]
                    for key in ("outcome", "targets", "failures", "version")
                    if key in item
                }
                for item in observations
            },
            "digest": hashlib.sha256(
                json.dumps(observations, sort_keys=True).encode()
            ).hexdigest(),
        }
        feed.pop("gap")
        if feed.get("error") == "Quarantined event":
            feed.pop("error")
        row.save(update_fields=["feeds", "updated_at"])
        return feed["rescan"]
