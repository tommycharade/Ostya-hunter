"""Small signed workload protocol. No caller-selected tenant, role, URL or policy."""

import hashlib
import hmac
import json
import re
import time
from datetime import datetime, timedelta

from api.db_utils import rls_transaction
from api.models import DiscoveryAttempt, DiscoveryRun, DiscoverySource, DiscoveryUnit
from architecture_evidence.agent_access import policy_for
from data_discovery.access import may_manage_scan
from data_discovery.bindings import approved_scope, bindings
from data_discovery.contract import (
    require,
    validate_manifest,
    validate_unit,
)
from data_discovery.detectors import worker_config
from data_discovery.registry import current_runtime, permitted, routed_binding
from data_discovery.service import create_run
from django.core.exceptions import ObjectDoesNotExist
from django.core.exceptions import ValidationError as ModelError
from django.http import JsonResponse
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST
from rest_framework.exceptions import ValidationError


class AwaitingTask(ValueError):
    """A legitimate worker may start before the next ECS poll."""


def submit(source, b, msg):
    run = DiscoveryRun.objects.select_for_update().get(
        source=source, id=msg["run"], tenant_id=source.tenant_id
    )
    require(permitted(source, run.intent))
    if source.scope.get("managed"):
        require(
            run.context.get("runtime") == b.get("runtime")
            and (run.intent != "validate" or run.context.get("probe_confirmed") is True)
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
    require(
        may_manage_scan(
            source.tenant_id, run.actor, source.resource.provider, run.intent
        )
    )
    action = msg["op"]
    if action == "claim" and not attempt.task and run.state == "PLANNING":
        raise AwaitingTask
    require(task == attempt.task)
    if action == "claim":
        require(run.state != "FINALISING" and attempt.state != "FINALISING")
        custom = worker_config(run, msg)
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
            **custom,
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
            "managed": bool(source.scope.get("managed")),
            "locator_key": b["locator_key"],
            "start": run.context.get("start"),
            "end": run.context.get("end"),
        }
    require(attempt.state in ("RUNNING", "FINALISING"))
    if action == "manifest":
        manifest = msg["manifest"]
        validate_manifest(manifest, run)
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
    validate_unit(row, source.scope, run)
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
    if source.scope.get("managed"):
        from data_discovery.scheduling import received

        return received(source, b, msg)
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
    require(
        may_manage_scan(
            source.tenant_id, policy.actor, source.resource.provider, "scheduled"
        )
    )
    key = hashlib.sha256(f"{msg['arn']}|{at.timestamp()}".encode()).hexdigest()
    create_run(source, policy.actor, key, policy, intent="scheduled", at=at)


@csrf_exempt
@require_POST
def callback(request, binding, managed=False):
    try:
        require(0 < int(request.META["CONTENT_LENGTH"]) <= 200000)
        # URL paths are captured by normal access logging. Keep the sealed route out.
        route = request.headers.get("Discovery-Route")
        require(bool(route) == managed)
        raw = request.body
        stamp = request.headers["Discovery-Time"]
        require(abs(time.time() - int(stamp)) <= 90)
        msg = json.loads(raw)
        tick = msg["op"] == "schedule"
        b = routed_binding(route, binding) if route else bindings()[str(binding)]
        key = b["schedule_key" if tick else "worker_key"].encode()
        mac = hmac.digest(key, stamp.encode() + b"." + raw, "sha256").hex()
        require(hmac.compare_digest(mac, request.headers["Discovery-Signature"]))
        with rls_transaction(b["tenant"]):
            policy_for(b["tenant"], lock=True)
            source = DiscoverySource.objects.select_for_update().get(
                binding=binding,
                tenant_id=b["tenant"],
                resource__provider__connected=True,
            )
            require(
                bool(route) == bool(source.scope.get("managed"))
                and (not tick or source.enabled)
                and current_runtime(source)
                and approved_scope(b, source.resource) == source.scope
            )
            if source.scope.get("kind") == "supabase":
                from data_discovery.supabase import exchange

                result = exchange(source, msg)
            else:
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
