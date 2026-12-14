"""Inventory, coverage proof and bounded management-history reconciliation."""

import hashlib
import json
import re
from datetime import UTC, datetime

from . import qualification
from .catalog import GLOBAL, OPERATIONS, OWNER, REVISION, expected

DAY = 86400
HEARTBEAT = 900
OVERLAP = 300
WINDOW = 3600


def discovery(previous, account, partition, identity, regions, now):
    if (
        partition != "aws"
        or not re.fullmatch(r"\d{12}", account)
        or identity.get("Account") != account
        or not re.fullmatch(
            r"arn:aws:(?:iam|sts)::" + account + r":.+", identity.get("Arn", "")
        )
    ):
        raise ValueError("identity_mismatch")
    active = set()
    seen = set()
    for row in regions:
        region = row["RegionName"]
        state = row["OptInStatus"]
        if (
            not re.fullmatch(r"[a-z]{2}(-[a-z]+)+-[0-9]+", region)
            or region in seen
            or state not in {"opted-in", "opt-in-not-required", "not-opted-in"}
        ):
            raise ValueError("invalid_inventory")
        seen.add(region)
        if state != "not-opted-in":
            active.add(region)
    if not active:
        raise ValueError("empty_inventory")
    regions = sorted(active)
    changed = any(
        previous.get(key) != value
        for key, value in {
            "regions": regions,
            "account": account,
            "partition": partition,
        }.items()
    )
    revision = int(previous.get("revision", 0)) + int(changed)
    return {
        "partition": partition,
        "account": account,
        "regions": regions,
        "revision": revision,
        "success": now,
        "changed": now if changed else previous["changed"],
    }


def epoch(inventory, binding, policy):
    return hashlib.sha256(
        json.dumps(
            [
                inventory["account"],
                inventory["partition"],
                inventory["revision"],
                inventory["regions"],
                str(binding),
                policy,
                REVISION,
                "bound-queue-probe-v1",
            ],
            sort_keys=True,
        ).encode()
    ).hexdigest()


def matrix(inventory, feeds, proofs, now, *, binding="", policy=None):
    """The legacy proofs argument is ignored. Only packaged test evidence qualifies a pair."""
    policy = policy or {}
    approvals = policy.get("activity", [])
    if not isinstance(approvals, list) or not all(
        isinstance(name, str) and OPERATIONS.get(name, {}).get("decision") == "activity"
        for name in approvals
    ):
        approvals = []
    rows = []
    reasons = []
    review = datetime.fromtimestamp(now, UTC).date().isoformat()
    if not inventory.get("success"):
        reasons.append("Inventory pending")
    elif not 0 <= now - inventory["success"] < DAY:
        reasons.append("Inventory stale")
    if inventory.get("error"):
        reasons.append(inventory["error"])
    regions = inventory.get("regions", [])
    if not regions:
        reasons.append("No confirmed regions")
    missing_global = {
        s
        for s in GLOBAL
        if not any(op["service"] == s for op in OPERATIONS.values())
        or set(GLOBAL[s]) - set(regions)
    }
    if missing_global:
        reasons.append("Missing global coverage")
    if inventory.get("unclassified"):
        reasons.append(
            "Unclassified global activity in " + ", ".join(inventory["unclassified"])
        )
    generation = epoch(inventory, binding, policy) if regions else None
    # Old receipt history remains available for audit. It has no authority
    # over release qualification or the health of the current queue route.
    verified, release_id = qualification.release()
    if not release_id:
        reasons.append("Release qualification missing or stale")
    qualified = 0
    services = {
        k: {
            "service": k,
            "regions": GLOBAL[k] or regions,
            "missing": 0,
            "required": 0,
            "feed": bool(regions) and not bool(set(GLOBAL[k]) - set(regions)),
        }
        for k in GLOBAL
    }
    for region in regions:
        f = feeds.get(region, {})
        gaps = []
        if (
            not binding
            or f.get("epoch") != generation
            or not f.get("healthy")
            or not 0 <= now - f.get("observed", 0) < HEARTBEAT
        ):
            gaps.append(f.get("reason") or "Feed unverified")
        probe = f.get("probe_at")
        if (
            type(probe) is not int
            or not 0 <= now - probe < HEARTBEAT
            or probe < inventory.get("changed", 0)
        ):
            gaps.append("Queue delivery probe missing or expired")
        if f.get("recovering"):
            gaps.append("History reconciliation pending")
        if f.get("gap"):
            gaps.append("Scoped rescan required")
        if f.get("error"):
            gaps.append(f["error"])
        missing = []
        required = expected(region)
        for name in sorted(required):
            op = OPERATIONS[name]
            service = op["service"]
            reason = None
            if op["expires"] < review:
                reason = "Classification expired"
            elif op["decision"] == "unsupported":
                reason = "Unsupported"
            elif op["decision"] == "activity" and name not in approvals:
                reason = "Activity approval required"
            elif (region, name) not in verified:
                reason = "Release qualification missing"
            if (region, name) in verified and op["expires"] >= review:
                qualified += 1
            if reason:
                missing.append({"operation": name, "reason": reason})
            if service in services:
                services[service]["required"] += 1
                services[service]["missing"] += int(bool(reason))
                services[service]["feed"] &= not bool(gaps)
        rows.append(
            {
                "region": region,
                "required": len(required),
                "missing": missing,
                "reasons": gaps,
                "feed": not gaps,
                "observed": f.get("observed"),
                "probe_at": probe if type(probe) is int else None,
                "history": f.get("history"),
                "gap": f.get("gap"),
                "lag": max(0, now - f["through"]) if f.get("through") else None,
            }
        )
    blocked = reasons or any(r["missing"] or r["reasons"] for r in rows)
    pending = not inventory.get("success") and not inventory.get("error")
    for row in rows:
        row["state"] = (
            "Pending"
            if row["region"] not in feeds
            else "Degraded"
            if row["reasons"] or row["missing"]
            else "Ready"
        )
    return {
        "state": "Pending" if pending else "Degraded" if blocked else "Ready",
        "team": policy.get("owner", OWNER),
        "revision": inventory.get("revision", 0),
        "refreshed": inventory.get("success"),
        "register": REVISION,
        "qualification": {
            "release": release_id,
            "qualified": qualified,
            "required": sum(r["required"] for r in rows),
        },
        "reasons": reasons,
        "regions": rows,
        "globals": list(services.values()),
        "unclassified": inventory.get("unclassified", []),
    }


def merge_gap(existing, interval):
    """Keep the full interval requiring a rescan until reconciliation is explicit."""
    bounds = [*(existing or []), *interval]
    return [min(bounds), max(bounds)]


def recover(cursor, now, limit, lookup, accept, checkpoint, *, data_events=False):
    """Persist each page before advancing. Caller serialises per-account/region calls."""
    cursor = dict(cursor)
    if data_events:
        cursor.update(
            error="Data events unavailable in management history",
            gap=merge_gap(
                cursor.get("gap"), [cursor.get("through", now - WINDOW), now]
            ),
        )
        checkpoint(cursor)
        return cursor
    horizon = now - 90 * DAY + 60
    if cursor.get("start", cursor.get("through", now)) < horizon:
        cursor = {
            "through": horizon,
            "gap": merge_gap(
                cursor.get("gap"), [cursor.get("start", cursor.get("through")), horizon]
            ),
        }
    if not cursor.get("end"):
        start = max(horizon, cursor.get("through", now - WINDOW) - OVERLAP)
        end = min(start + WINDOW, now - 120)
        if end <= start:
            return cursor
        cursor.update(start=start, end=end)
    cursor.pop("error", None)
    for _ in range(min(10, limit)):
        try:
            page = lookup(cursor["start"], cursor["end"], cursor.get("token"))
        except Exception as exc:
            code = (
                getattr(exc, "response", {}).get("Error", {}).get("Code", "unavailable")
            )
            if code == "InvalidNextTokenException":
                cursor.pop("token", None)
                cursor["error"] = "History token expired"
            else:
                cursor["error"] = (
                    "History throttled" if "Throttl" in code else "History unavailable"
                )
            checkpoint(cursor)
            return cursor
        if not isinstance(page.get("Events"), list):
            raise ValueError("invalid_history_page")
        for record in page["Events"]:
            if accept(record) is False:
                cursor["gap"] = merge_gap(
                    cursor.get("gap"), [cursor["start"], cursor["end"]]
                )
        cursor["history"] = now
        if page.get("NextToken") and page["NextToken"] == cursor.get("token"):
            cursor.pop("token")
            cursor["error"] = "History pagination stalled"
            checkpoint(cursor)
            break
        if page.get("NextToken"):
            cursor["token"] = page["NextToken"]
            checkpoint(dict(cursor))
        else:
            cursor["through"] = cursor.pop("end")
            cursor.pop("start")
            cursor.pop("token", None)
            checkpoint(dict(cursor))
            break
    return cursor
