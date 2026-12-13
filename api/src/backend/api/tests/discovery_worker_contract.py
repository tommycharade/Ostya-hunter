"""Run explicitly via scripts/data-discovery/contract.sh with a disposable database."""

import json
import time
from pathlib import Path

import pytest
from django.urls import reverse

from .test_discovery_runtime import inventory, platform  # noqa: F401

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
def test_packaged_worker_with_synthetic_aws(platform):  # noqa: F811
    p = platform
    p.register()
    p.cycle()
    url = reverse(
        "discovery-managed",
        kwargs={"binding": p.uid},
    )
    for operation in ("validate", "scan"):
        assert (p.probe() if operation == "validate" else p.run()).status_code == 202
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
                "fixture-email@" not in msg["data"] and "private.txt" not in msg["data"]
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
            put("response", {"status": response.status_code, "data": response.json()})
            assert response.status_code == 200, op
            if op == "manifest":
                break
        assert ops[0] == "claim" and ops[-1] == "manifest"
        assert ops.count("unit") == int(operation == "scan")
        p.stop()
        job = p.source.runs.get(pk=p.job.pk)
        assert job.state == "COMPLETED" and p.source.validated
        if operation == "scan":
            findings = set(
                p.source.policies.get().issues.values_list("entity", flat=True)
            )
            assert "EMAIL_ADDRESS" in findings and job.coverage == "FULL"
        else:
            assert (
                job.summary["reason"] == "ACCESS_OK"
                and job.summary["checks"]["trust"] == "PASS"
            )
        print("PASS", p.source.scope["kind"], operation, ops, flush=True)
