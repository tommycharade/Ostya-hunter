"""Small signed workload protocol. No caller-selected tenant, role, URL or policy."""

import hashlib
import hmac
import json
import re
import time
from datetime import datetime, timedelta

from api.db_utils import rls_transaction
from api.models import DiscoveryAttempt, DiscoveryRun, DiscoverySource, DiscoveryUnit
from architecture_evidence.authorization import may_manage_scan
from data_discovery.bindings import approved_scope, bindings
from data_discovery.service import create_run
from django.core.exceptions import ObjectDoesNotExist
from django.core.exceptions import ValidationError as ModelError
from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST
from rest_framework.exceptions import ValidationError

REASONS = {
    "END",
    "DENIED",
    "KMS_DENIED",
    "READ_ERROR",
    "NETWORK_ERROR",
    "SOURCE_CHANGED",
    "ENUMERATION_ERROR",
    "OUTSIDE_SCOPE",
    "THROTTLED",
    "UNIT_LIMIT",
    "BYTE_LIMIT",
    "TIME_LIMIT",
    "ARCHIVED",
}
OUTCOMES = (REASONS - {"END", "ENUMERATION_ERROR", "UNIT_LIMIT", "TIME_LIMIT"}) | {
    "OUTSIDE_WINDOW",
    "PARSER_TIMEOUT",
    "SAMPLED_OUT",
    "UNSUPPORTED",
    "OVERSIZE",
    "MALFORMED",
    "FIELD_LIMIT",
    "MATCH_LIMIT",
    "FULL",
}
ENTITIES = {"UK_NINO", "EMAIL_ADDRESS", "UK_POSTCODE", "CREDIT_CARD", "IBAN_CODE"}


class AwaitingTask(ValueError):
    """A legitimate worker may start before the next ECS poll."""


def require(condition):
    if not condition:
        raise ValueError("Invalid workload message")


def integer(n, limit):
    return type(n) is int and 0 <= n <= limit


def validate_unit(row, scope):
    require(
        set(row)
        <= set(
            "outcome locator version bytes fields hits timestamp ingestion format".split()
        )
    )
    require(
        row["outcome"] in OUTCOMES
        and integer(row["bytes"], 2097153)
        and integer(row["fields"], 10000)
    )
    for key in ("locator", "version"):
        require(re.fullmatch("[a-f0-9]{64}", row[key]))
    require(row.get("format", "text") in ("csv", "json", "jsonl", "text"))
    for key in ("timestamp", "ingestion"):
        require(integer(row.get(key, 0), 10**14))
    require(isinstance(row["hits"], list) and len(row["hits"]) <= 500)
    for hit in row["hits"]:
        require(set(hit) == {"entity", "offset", "position", "score"})
        require(
            hit["entity"] in ENTITIES
            or (scope.get("customer") and hit["entity"] == "CUSTOMER_ID")
        )
        require(
            type(hit["score"]) in (float, int)
            and 0 <= hit["score"] <= 1
            and integer(hit["offset"], 2097152)
        )
        require(
            isinstance(hit["position"], list)
            and 0 < len(hit["position"]) <= 24
            and all(integer(n, 2097152) for n in hit["position"])
        )


def submit(source, b, msg):
    run = DiscoveryRun.objects.select_for_update().get(
        source=source, id=msg["run"], tenant_id=source.tenant_id
    )
    attempt = DiscoveryAttempt.objects.get(
        run=run, id=msg["attempt"], tenant_id=source.tenant_id
    )
    require(
        attempt.deadline > timezone.now()
        and attempt.state in ("CLAIMED", "RUNNING", "FINALISING")
    )
    require(run.state in ("PLANNING", "RUNNING", "FINALISING"))
    task = msg["task"]
    require(
        re.fullmatch(
            re.escape(b["cluster"].replace(":cluster/", ":task/")) + "/[a-f0-9]{32}",
            task,
        )
    )
    require(may_manage_scan(source.tenant_id, run.actor, source.resource.provider))
    action = msg["op"]
    if action == "claim" and not attempt.task and run.state == "PLANNING":
        raise AwaitingTask
    require(task == attempt.task)
    if action == "claim":
        require(run.state != "FINALISING" and attempt.state != "FINALISING")
        attempt.state = run.state = "RUNNING"
        attempt.save()
        run.save()
        config = (
            run.policy.settings
            if run.policy_id
            else {"units": 1, "bytes": 1, "mode": "full", "seconds": 120}
        )
        return {
            **config,
            **{
                k: b.get(k, "")
                for k in (
                    "region",
                    "role",
                    "account",
                    "external",
                    "kind",
                    "name",
                    "prefix",
                    "version",
                    "customer",
                )
            },
            "intent": run.intent,
            "locator_key": b["locator_key"],
            "start": run.context.get("start"),
            "end": run.context.get("end"),
        }
    require(attempt.state in ("RUNNING", "FINALISING"))
    if action == "manifest":
        manifest = msg["manifest"]
        require(
            set(manifest)
            <= {
                "count",
                "reason",
                "checks",
                "elapsed",
                "calls",
                "retries",
                "delivered",
            }
        )
        require(
            integer(manifest["count"], 1000)
            and manifest["count"] == run.summary.get("selected", 0)
        )
        for key in ("elapsed", "calls", "retries"):
            require(integer(manifest.get(key, 0), 100000))
        require(integer(manifest.get("delivered", 0), 1073741824))
        if run.intent == "validate":
            checks = manifest["checks"]
            require(
                set(checks) == {"identity", "network", "read", "decrypt"}
                and all(
                    v in ("PASS", "UNKNOWN", "FAIL", "NOT_REQUIRED")
                    for v in checks.values()
                )
            )
            require(
                manifest["reason"] in REASONS | {"ACCESS_OK", "EMPTY", "WRONG_ACCOUNT"}
            )
            if manifest["reason"] == "ACCESS_OK":
                require(
                    all(checks[k] == "PASS" for k in ("identity", "network", "read"))
                )
        else:
            require(manifest["reason"] in REASONS and "checks" not in manifest)
        require(not attempt.manifest or attempt.manifest == manifest)
        attempt.manifest = manifest
        attempt.state = run.state = "FINALISING"
        attempt.save()
        run.save()
        return {}
    require(run.state == "RUNNING")
    if action == "check":
        return {}
    require(action == "unit" and run.policy_id)
    row = msg["unit"]
    validate_unit(row, source.scope)
    unit, new = DiscoveryUnit.objects.get_or_create(
        tenant_id=source.tenant_id,
        attempt=attempt,
        locator=row["locator"],
        defaults={"result": row},
    )
    require(new or unit.result == row)
    if new:
        for key, delta in (("selected", 1), ("bytes", row["bytes"])):
            run.summary[key] = run.summary.get(key, 0) + delta
        require(
            run.summary["selected"] <= run.policy.settings["units"]
            and run.summary["bytes"] <= run.policy.settings["bytes"]
        )
        run.save()
    return {}


def scheduled(source, b, msg):
    at = datetime.fromisoformat(msg["time"])
    require(
        msg["arn"] == b["schedule"]
        and timezone.now() - timedelta(minutes=30)
        < at
        <= timezone.now() + timedelta(minutes=1)
    )
    if not source.schedule:
        return
    policy = source.policies.get(id=source.schedule)
    if policy.inserted_at > at or at.hour % policy.settings["frequency"]:
        return
    require(may_manage_scan(source.tenant_id, policy.actor, source.resource.provider))
    key = hashlib.sha256(f"{msg['arn']}|{at.timestamp()}".encode()).hexdigest()
    create_run(source, policy.actor, key, policy, intent="scheduled", at=at)


@csrf_exempt
@require_POST
def callback(request, binding):
    try:
        b = bindings()[str(binding)]
        require(0 < int(request.META["CONTENT_LENGTH"]) <= 200000)
        raw = request.body
        stamp = request.headers["Discovery-Time"]
        require(abs(time.time() - int(stamp)) <= 90)
        msg = json.loads(raw)
        tick = msg["op"] == "schedule"
        key = b["schedule_key" if tick else "worker_key"].encode()
        mac = hmac.digest(key, stamp.encode() + b"." + raw, "sha256").hex()
        require(hmac.compare_digest(mac, request.headers["Discovery-Signature"]))
        with rls_transaction(b["tenant"]):
            source = DiscoverySource.objects.select_for_update().get(
                binding=binding,
                tenant_id=b["tenant"],
                enabled=True,
                resource__provider__connected=True,
            )
            require(approved_scope(b, source.resource) == source.scope)
            result = scheduled(source, b, msg) if tick else submit(source, b, msg)
        response = JsonResponse(result or {})
        response["Cache-Control"] = "no-store"
        return response
    except AwaitingTask:
        return JsonResponse({"error": "Awaiting task verification"}, status=503)
    except (
        ValueError,
        KeyError,
        TypeError,
        ValidationError,
        ObjectDoesNotExist,
        ModelError,
        AttributeError,
        OverflowError,
    ):
        return JsonResponse({"error": "Workload denied"}, status=403)
