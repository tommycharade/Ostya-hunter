"""Run explicitly via scripts/data-discovery/contract.sh with a disposable database."""

import json
import time
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

import pytest
from data_discovery import scheduling
from django.urls import reverse
from django.utils import timezone

from .test_discovery_automation import (
    approved,
    command,
    disconnect,
    step,
    use_customer,
)  # noqa: F401
from .test_discovery_automation import (
    ops as automation_fixture,  # noqa: F401
)
from .test_discovery_detectors import ATTRS, SAMPLES, call
from .test_discovery_runtime import inventory, platform  # noqa: F401
from .test_discovery_scheduling import request, tick

pytestmark = pytest.mark.django_db


def put(path, value):
    path = Path("/wire") / path
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value))
    tmp.rename(path)


def take(path):
    path = Path("/wire") / path
    deadline = time.monotonic() + 65
    while not path.exists():
        assert not Path("/wire/failed").exists(), (
            "Worker could not complete the contract"
        )
        assert time.monotonic() < deadline, "Scanner stopped responding"
        time.sleep(0.04)
    message = json.loads(path.read_bytes())
    path.unlink()
    return message


@pytest.mark.parametrize("platform", [False, True], indirect=True, ids=["s3", "logs"])
def test_packaged_worker_with_synthetic_aws(automation_fixture, settings):  # noqa: F811
    p = automation_fixture
    recurring = p.source.scope["kind"] == "logs"
    if recurring:
        settings.DISCOVERY_MANAGED_SCHEDULING = True
        p.prepare(timer=True)
    with patch("api.management.commands.discovery_runtime.time.sleep"):
        assert command(p, approve=approved(p), watch=True)["state"] == "VERIFIED"
    assert not p.source.enabled
    p.cycle()
    p.handoff()
    published = call(p.api, "publish-detector", **ATTRS, samples=SAMPLES, confirm=True)
    assert published.status_code == 201
    ref = published.json()["data"]["id"]
    entity = "CUSTOM_" + ref.replace("-", "")
    limits = {"units": 5, "bytes": 4096, "seconds": 180, "detectors": [ref]}
    url = reverse(
        "discovery-managed",
        kwargs={"binding": p.uid},
    )
    now = timezone.now
    with patch("django.utils.timezone.now", side_effect=now) as clock:
        for operation in ("validate", "scheduled" if recurring else "scan"):
            if operation == "scheduled":
                assert p.post("schedule", **request(p, **limits)).status_code == 200
                at = scheduling.next_window(p.source.policies.get())
                offset = at - now()
                clock.side_effect = lambda: now() + offset
                p.cycle()
                for _ in range(2):
                    assert tick(p, at).status_code == 200
                assert p.source.runs.filter(intent="scheduled").count() == 1
            else:
                assert (
                    p.probe()
                    if operation == "validate"
                    else p.post(
                        "run",
                        hours=1,
                        frequency=0,
                        mode="full",
                        rule="prohibit",
                        **limits,
                    )
                ).status_code == 202
            p.launch(claim=False)
            assert p.job.intent == operation
            put(
                "job",
                {
                    "RUN": str(p.job.pk),
                    "ATTEMPT": str(p.attempt.pk),
                    "TASK": p.task["taskArn"],
                    "WORKER_KEY": p.keys["worker_key"],
                    "CALLBACK_ROUTE": p.doc["parameters"]["CallbackRoute"],
                    "CALLBACK": "https://fixture.invalid" + url,
                    "AWS_REGION": "eu-west-2",
                },
            )
            ops = []
            while True:
                msg = take("request")
                op = json.loads(msg["data"])["op"]
                assert msg["route"] and msg["route"] not in msg["url"]
                assert msg["url"] == "https://fixture.invalid" + url
                assert (
                    "fixture-email@" not in msg["data"]
                    and "private.txt" not in msg["data"]
                    and "EMP-" not in msg["data"]
                )
                ops.append(op)
                response = p.api.post(
                    url,
                    msg["data"].encode(),
                    content_type="application/json",
                    HTTP_DISCOVERY_ROUTE=msg["route"],
                    HTTP_DISCOVERY_TIME=msg["time"],
                    HTTP_DISCOVERY_SIGNATURE=msg["signature"],
                )
                put(
                    "response",
                    {"status": response.status_code, "data": response.json()},
                )
                assert response.status_code == 200, op
                if op == "manifest":
                    break
            assert ops[0] == "claim" and ops[-1] == "manifest"
            assert ops.count("unit") == int(operation != "validate")
            p.stop()
            job = p.source.runs.get(pk=p.job.pk)
            assert job.state == "COMPLETED" and p.source.validated
            if operation != "validate":
                findings = set(
                    p.source.policies.get().issues.values_list("entity", flat=True)
                )
                assert "EMAIL_ADDRESS" in findings and job.coverage == "FULL"
                assert entity in findings and job.summary["matches"][entity] == 1
                assert "EMP-" not in json.dumps(job.summary)
            else:
                assert (
                    job.summary["reason"] == "ACCESS_OK"
                    and job.summary["checks"]["trust"] == "PASS"
                )
            print("PASS", p.source.scope["kind"], operation, ops, flush=True)

        disconnect(p)
        assert step(p, "deprovision")["state"] == "DELETING"
        p.stack["StackStatus"] = "DELETE_COMPLETE"
        assert step(p, "deprovision")["state"] == "PLATFORM_RETIRED"
        use_customer(p)
        assert step(p, "check-reader")["state"] == "SESSION_WAIT"
        later = timezone.now() + timedelta(hours=13)
        clock.side_effect = lambda: later
        assert step(p, "check-reader")["state"] == "REVOKED"
        assert (
            not p.source.grant_pending
            and not p.source.enabled
            and not p.source.schedule
        )
        assert p.source.runs.filter(state="COMPLETED").count() == 2
        print("PASS", p.source.scope["kind"], "revocation and history", flush=True)
