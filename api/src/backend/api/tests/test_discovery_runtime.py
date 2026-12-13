"""Signed release and managed handoff against isolated AWS doubles only."""

import hashlib
import hmac
import json
import time
from copy import deepcopy
from datetime import timedelta
from pathlib import Path
from unittest.mock import Mock
from uuid import uuid4

import pytest
from api.models import DiscoveryGrant, DiscoveryRuntime
from botocore.exceptions import ClientError
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from data_discovery import managed
from data_discovery.onboarding import encode
from django.urls import reverse
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .test_discovery import row
from .test_discovery_onboarding import (  # noqa: F401
    approve,
    attrs,
    inventory,
    proposal,
    send,
)

pytestmark = pytest.mark.django_db


def runtime_template():
    roots = (*Path(__file__).resolve().parents, Path("/code"))
    for root in roots:
        path = root / "infra/data-discovery/runtime.json"
        if path.is_file():
            return json.loads(path.read_text())
    pytest.fail("Mount the repository to verify the infrastructure contract")


def test_release_template():
    template = runtime_template()
    assert hashlib.sha256(encode(template)).hexdigest() == managed.TEMPLATE_SHA256
    props = {name: r["Properties"] for name, r in template["Resources"].items()}
    assert props["Timer"]["State"] == {"Ref": "TimerState"}
    assert template["Parameters"]["TimerState"]["Default"] == "DISABLED"
    task = props["Definition"]["ContainerDefinitions"][0]
    assert ":::${WorkerVersion}" in str(task["Secrets"])
    tick = props["Tick"]
    assert (
        "VersionId" in tick["Code"]["ZipFile"]
        and "Discovery-Route" in tick["Code"]["ZipFile"]
    )
    assert "CallbackRoute" not in str(tick["Environment"]["Variables"]["URL"])
    callback, route = task["Environment"]
    assert "CallbackRoute" not in str(callback)
    assert route["Name"] == "CALLBACK_ROUTE" and "CallbackRoute" in str(route)
    assert (
        "DISABLED"
        == props["Workflow"]["Definition"]["States"]["Inspect"]["Parameters"][
            "NetworkConfiguration"
        ]["AwsvpcConfiguration"]["AssignPublicIp"]
    )
    policy = props["ControllerPolicy"]["PolicyDocument"]
    for denied in (
        "iam:PassRole",
        "sts:AssumeRole",
        "s3:",
        "logs:",
        "ecs:RunTask",
        "CreateStack",
        "UpdateStack",
    ):
        assert denied not in str(policy)


class Platform:
    """A private test signer, read-only stack and simulated task execution."""

    def __init__(self, api, grant, settings, monkeypatch):
        self.api, self.grant, self.tenant, self.uid = (
            api,
            grant,
            grant.tenant_id,
            grant.pk,
        )
        self.signer = Ed25519PrivateKey.generate()
        settings.DISCOVERY_MANAGED_EXECUTION = True
        settings.DISCOVERY_RELEASE_PUBLIC_KEY = (
            self.signer.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()
        )
        self.keys = {
            k: uuid4().hex for k in ("locator_key", "worker_key", "schedule_key")
        }
        self.cf, self.sfn, self.ecs = Mock(), Mock(), Mock()
        self.scheduler = Mock()
        fake = {
            "scheduler": self.scheduler,
            "cloudformation": self.cf,
            "stepfunctions": self.sfn,
            "ecs": self.ecs,
        }
        monkeypatch.setattr(managed, "client", lambda service, region: fake[service])
        self.secret = Mock(return_value=self.keys)
        monkeypatch.setattr(managed.registry, "load_secret", self.secret)
        self.prepare()

    def prepare(self, timer=False):
        prefix = f"arn:aws:secretsmanager:eu-west-2:111111111111:secret:ostya/discovery/{self.uid}/"
        self.params = {
            "TimerState": "ENABLED" if timer else "DISABLED",
            "RepositoryName": "fixture",
            "ImageDigest": "sha256:" + "a" * 64,
            "ApiOrigin": "https://fixture.invalid",
            "Subnets": "subnet-12345678,subnet-87654321",
            "SecurityGroup": "sg-12345678",
            "WorkerSecret": prefix + "worker-abc123",
            "ScheduleSecret": prefix + "schedule-xyz789",
            "ControllerSuffix": "def456",
            "WorkerVersion": uuid4().hex,
            "ScheduleVersion": uuid4().hex,
            "ControllerVersion": uuid4().hex,
        }
        self.expires = (timezone.now() + timedelta(days=2)).isoformat()
        self.doc = managed.plan(self.tenant, self.uid, self.params, self.expires)
        self.release = {
            "plan": self.doc,
            "signature": self.signer.sign(managed.DOMAIN + encode(self.doc)).hex(),
        }
        self.output = {
            "TaskRoleArn": self.doc["worker"],
            "ClusterArn": "arn:aws:ecs:eu-west-2:111111111111:cluster/fixture",
            "ExecutionRoleArn": "arn:aws:iam::111111111111:role/Execution",
            "WorkflowRoleArn": "arn:aws:iam::111111111111:role/Workflow",
            "ControllerPolicyArn": "arn:aws:iam::111111111111:policy/Controller",
            "TimerRoleArn": "arn:aws:iam::111111111111:role/Timer",
            "TimerTargetArn": "arn:aws:lambda:eu-west-2:111111111111:function:Tick",
            "TimerArn": "arn:aws:scheduler:eu-west-2:111111111111:schedule/default/fixture",
            "TaskDefinition": "arn:aws:ecs:eu-west-2:111111111111:task-definition/fixture:"
            + str(self.doc["revision"]),
            "StateMachine": "arn:aws:states:eu-west-2:111111111111:stateMachine:fixture",
        }
        self.stack = {
            "StackName": self.doc["stack"],
            "StackStatus": "CREATE_COMPLETE",
            "StackId": "arn:aws:cloudformation:eu-west-2:111111111111:stack/"
            + self.doc["stack"]
            + "/fixture",
            "Parameters": [
                {"ParameterKey": k, "ParameterValue": v}
                for k, v in self.doc["parameters"].items()
            ],
            "Outputs": [
                {"OutputKey": k, "OutputValue": v} for k, v in self.output.items()
            ],
        }
        self.cf.describe_stacks.return_value = {"Stacks": [self.stack]}
        self.template = runtime_template()
        self.cf.get_template.side_effect = lambda **kwargs: {
            "TemplateBody": deepcopy(self.template)
        }
        self.scheduler.get_schedule.return_value = {
            **deepcopy(self.template["Resources"]["Timer"]["Properties"]),
            "State": self.params["TimerState"],
            "Arn": self.output["TimerArn"],
        }
        self.scheduler.get_schedule.return_value["Target"].update(
            Arn=self.output["TimerTargetArn"], RoleArn=self.output["TimerRoleArn"]
        )
        flow = runtime_template()["Resources"]["Workflow"]["Properties"]["Definition"]
        flow["States"]["Inspect"]["Parameters"].update(
            Cluster=self.output["ClusterArn"],
            TaskDefinition=self.output["TaskDefinition"],
            NetworkConfiguration={
                "AwsvpcConfiguration": {
                    "SecurityGroups": ["sg-12345678"],
                    "Subnets": ["subnet-12345678", "subnet-87654321"],
                    "AssignPublicIp": "DISABLED",
                }
            },
        )
        self.sfn.describe_state_machine.return_value = {
            "status": "ACTIVE",
            "type": "STANDARD",
            "stateMachineArn": self.output["StateMachine"],
            "roleArn": self.output["WorkflowRoleArn"],
            "definition": json.dumps(flow),
        }

    @property
    def source(self):
        return self.grant.source.__class__.objects.get(pk=self.grant.source_id)

    def register(self):
        return managed.register(self.tenant, self.uid, self.release)

    def cycle(self):
        managed.cycle(self.tenant, self.uid)

    def post(self, action, **data):
        return self.api.post(
            reverse("discovery-" + action, args=[self.grant.source_id]),
            json.dumps(
                {
                    "data": {
                        "type": "discovery-sources",
                        "attributes": {"key": str(uuid4()), **data},
                    }
                }
            ),
            content_type="application/vnd.api+json",
        )

    def handoff(self):
        start = self.post("handoff", runtime=self.doc["runtime"])
        assert start.status_code == 200, start.content
        details = start.json()["data"]["attributes"]
        response = self.post(
            "complete",
            ticket=details["ticket"],
            role=self.doc["parameters"]["ContentRole"],
        )
        assert response.status_code == 200, response.content

    def probe(self):
        return self.post("validate", confirm_probe=True, runtime=self.doc["runtime"])

    def run(self):
        return self.post(
            "run",
            units=5,
            bytes=4096,
            hours=1,
            seconds=180,
            mode="full",
            rule="prohibit",
            frequency=0,
        )

    def deliver(self, op, **data):
        msg = {
            "op": op,
            "task": self.task["taskArn"],
            "run": str(self.job.pk),
            "attempt": str(self.attempt.pk),
            **data,
        }
        body = json.dumps(msg).encode()
        stamp = str(int(time.time()))
        mac = hmac.digest(
            self.keys["worker_key"].encode(), stamp.encode() + b"." + body, "sha256"
        ).hex()
        return self.api.post(
            reverse(
                "discovery-managed",
                kwargs={
                    "binding": self.uid,
                },
            ),
            body,
            content_type="application/json",
            HTTP_DISCOVERY_TIME=stamp,
            HTTP_DISCOVERY_SIGNATURE=mac,
            HTTP_DISCOVERY_ROUTE=self.doc["parameters"]["CallbackRoute"],
        )

    def launch(self, *, claim=True):
        self.sfn.describe_execution.side_effect = ClientError(
            {"Error": {"Code": "ExecutionDoesNotExist"}}, "DescribeExecution"
        )
        self.cycle()
        self.job = self.source.runs.get(state="PLANNING")
        self.attempt = self.job.attempts.get()
        assert self.sfn.start_execution.call_args.kwargs["name"] == str(self.attempt.pk)
        self.task = {
            "taskArn": "arn:aws:ecs:eu-west-2:111111111111:task/fixture/" + uuid4().hex,
            "lastStatus": "RUNNING",
            "startedBy": str(self.attempt.pk),
            "taskDefinitionArn": self.output["TaskDefinition"],
            "containers": [
                {"name": "scanner", "imageDigest": self.params["ImageDigest"]}
            ],
        }
        self.sfn.describe_execution.side_effect = None
        self.sfn.describe_execution.return_value = {"status": "RUNNING"}
        self.ecs.list_tasks.return_value = {"taskArns": [self.task["taskArn"]]}
        self.ecs.describe_tasks.return_value = {"tasks": [self.task]}
        assert self.deliver("claim").status_code == 503
        self.cycle()
        if not claim:
            return
        response = self.deliver("claim")
        assert (
            response.status_code == 200
            and response.headers["Cache-Control"] == "no-store"
        )
        assert response.json()["managed"] is True
        return response.json()

    def stop(self, status="SUCCEEDED"):
        self.sfn.describe_execution.return_value = {"status": status}
        self.task["lastStatus"] = "STOPPED"
        self.task["containers"][0]["exitCode"] = 0
        self.ecs.list_tasks.return_value = {"taskArns": []}
        self.cycle()


@pytest.fixture
def platform(request, authenticated_client, inventory, settings, monkeypatch):  # noqa: F811
    logs = getattr(request, "param", False)
    chosen = inventory[int(logs)]
    prepared = proposal(
        authenticated_client,
        chosen,
        **({"mode": "logs", "selector": ""} if logs else {}),
    )
    attrs(approve(authenticated_client, attrs(prepared)))
    return Platform(
        authenticated_client, DiscoveryGrant.objects.get(), settings, monkeypatch
    )


def test_registration_checks_before_writes(platform, settings):
    p = platform
    bad = deepcopy(p.release)
    bad["plan"]["parameters"]["ApiOrigin"] = "https://other.invalid"
    with pytest.raises(managed.InvalidSignature):
        managed.register(p.tenant, p.uid, bad)
    with pytest.raises(ValidationError):
        managed.register(uuid4(), p.uid, p.release)
    p.cf.describe_stacks.assert_not_called()
    for target, key, value in [
        (p.stack, "StackStatus", "ROLLBACK_COMPLETE"),
        (
            p.stack,
            "StackId",
            "arn:aws:cloudformation:eu-west-2:222222222222:stack/wrong",
        ),
        (p.template, "Description", "altered"),
        (p.stack["Outputs"][0], "OutputValue", "wrong-worker"),
        (p.stack["Parameters"][0], "ParameterValue", "wrong-repository"),
        (p.sfn.describe_state_machine.return_value, "definition", "{}"),
    ]:
        original = target[key]
        target[key] = value
        with pytest.raises(ValidationError):
            p.register()
        target[key] = original
    p.secret.assert_not_called()
    p.secret.return_value = {}
    with pytest.raises(ValidationError):
        p.register()
    assert not DiscoveryRuntime.objects.exists() and not p.source.enabled
    p.secret.return_value = p.keys
    runtime = p.register()
    assert p.register().pk == runtime.pk and DiscoveryRuntime.objects.count() == 1
    assert not p.source.enabled and not p.source.controller_seen
    assert p.probe().status_code == 403
    p.cycle()
    assert p.post("validate").status_code == 400
    assert (
        p.post("validate", confirm_probe=True, runtime=str(uuid4())).status_code == 400
    )
    assert (
        p.post("validate", confirm_probe=False, runtime=p.doc["runtime"]).status_code
        == 400
    )
    assert p.run().status_code in (400, 403)
    assert not p.source.runs.exists()
    settings.DISCOVERY_MANAGED_EXECUTION = False
    assert p.probe().status_code == 403


@pytest.mark.parametrize("platform", [False, True], indirect=True, ids=["s3", "logs"])
def test_managed_roundtrip(platform):
    p = platform
    p.register()
    p.cycle()
    p.handoff()
    response = p.probe()
    assert response.status_code == 202, response.content
    assert response.json()["data"]["attributes"]["scope"]["runtime_state"] == "ready"
    for secret in (
        *p.keys.values(),
        p.doc["parameters"]["CallbackRoute"],
        "authority",
        "signer",
    ):
        assert secret not in response.content.decode()
    config = p.launch()
    assert config["units"] == config["bytes"] == 1 and config["intent"] == "validate"
    checks = {
        "identity": "PASS",
        "network": "PASS",
        "read": "PASS",
        "decrypt": "UNKNOWN",
    }
    manifest = {"reason": "ACCESS_OK", "count": 0, "checks": checks}
    assert p.deliver("manifest", manifest=manifest).status_code == 403
    checks["trust"] = "PASS"
    assert p.deliver("manifest", manifest=manifest).status_code == 403
    checks["decrypt"] = "NOT_REQUIRED"
    assert p.deliver("manifest", manifest=manifest).status_code == 200
    assert not p.source.enabled
    p.stop()
    assert p.source.enabled and p.source.validated
    assert p.run().status_code == 202
    config = p.launch()
    unit = row(match=True)
    if config["kind"] == "logs":
        unit.update(timestamp=config["start"], ingestion=config["start"], format="text")
        assert (
            p.deliver("unit", unit=dict(unit, timestamp=config["end"])).status_code
            == 403
        )
    assert p.deliver("unit", unit=unit).status_code == 200
    assert p.deliver("unit", unit=unit).status_code == 200
    assert (
        p.deliver("manifest", manifest={"reason": "END", "count": 1}).status_code == 200
    )
    p.stop()
    assert p.source.policies.get().issues.count() == 1
    p.prepare()
    p.register()
    assert (
        not p.source.enabled and not p.source.validated and not p.source.controller_seen
    )
    assert p.source.policies.get().issues.count() == 1
    p.cycle()
    assert p.run().status_code in (400, 403)


def test_drift_fences_and_drains(platform):
    p = platform
    p.register()
    p.cycle()
    p.handoff()
    assert p.probe().status_code == 202
    p.launch()
    p.stack["StackStatus"] = "UPDATE_IN_PROGRESS"
    with pytest.raises(ValidationError):
        p.cycle()
    assert (
        not p.source.controller_seen and p.source.runs.get().state == "CANCEL_REQUESTED"
    )
    p.ecs.stop_task.assert_called_once()
    assert p.deliver("check").status_code == 403
    with pytest.raises(ValidationError):
        p.stop("ABORTED")
    assert p.source.runs.get().state == "CANCELLED"
    assert not p.source.enabled


def test_controller_commands_and_staleness(platform, monkeypatch):
    from io import StringIO

    from django.core.management import call_command
    from django.core.management.base import CommandError

    p = platform
    target = ["--binding", str(p.uid), "--tenant", str(p.tenant)]
    output = StringIO()
    monkeypatch.setattr(
        "sys.stdin",
        StringIO(json.dumps({"parameters": p.params, "expires": p.expires})),
    )
    call_command("discovery", "plan-runtime", *target, stdout=output)
    assert json.loads(output.getvalue())["runtime"] == p.doc["runtime"]
    p.cf.describe_stacks.assert_not_called()
    with pytest.raises(CommandError):
        call_command("discovery", "verify-runtime", *target)
    monkeypatch.setattr("sys.stdin", StringIO(json.dumps(p.release)))
    out = StringIO()
    call_command("discovery", "verify-runtime", *target, "--apply", stdout=out)
    assert out.getvalue().strip() == p.doc["runtime"]
    call_command("discovery", "reconcile", *target)
    assert p.source.controller_seen
    stale = p.source
    stale.controller_seen = timezone.now() - timedelta(minutes=2)
    stale.save()
    assert p.probe().status_code == 403
    p.cycle()
    p.handoff()
    assert p.probe().status_code == 202
    attrs(send(p.api, "disconnect", source=str(p.source.pk)))
    assert not p.source.enabled and p.source.runs.get().state == "CANCELLED"
    with pytest.raises(ValidationError):
        p.cycle()
    p.sfn.start_execution.assert_not_called()


@pytest.mark.parametrize("reason", ["EMPTY", "ZERO_LENGTH", "TRUST_FAILED", "DENIED"])
def test_inconclusive_probe_cannot_enable(platform, reason):
    p = platform
    p.register()
    p.cycle()
    p.handoff()
    assert p.probe().status_code == 202
    p.launch()
    checks = {
        "identity": "UNKNOWN",
        "network": "PASS",
        "read": "UNKNOWN",
        "decrypt": "UNKNOWN",
        "trust": "FAIL" if reason == "TRUST_FAILED" else "PASS",
    }
    result = p.deliver(
        "manifest", manifest={"reason": reason, "count": 0, "checks": checks}
    )
    assert result.status_code == 200
    p.stop()
    assert not p.source.enabled and not p.source.validated
    assert p.source.runs.get().summary["reason"] == reason


def test_no_restart_without_task_evidence(platform):
    p = platform
    p.register()
    p.cycle()
    p.handoff()
    assert p.probe().status_code == 202
    p.sfn.describe_execution.side_effect = ClientError(
        {"Error": {"Code": "ExecutionDoesNotExist"}}, "DescribeExecution"
    )
    p.cycle()
    job = p.source.runs.get()
    job.attempts.update(updated_at=timezone.now() - timedelta(minutes=5))
    p.sfn.describe_execution.side_effect = None
    p.sfn.describe_execution.return_value = {"status": "FAILED"}
    p.ecs.list_tasks.return_value = {"taskArns": []}
    p.cycle()
    job.refresh_from_db()
    assert job.state == "PLANNING" and job.attempts.count() == 1
    assert p.sfn.start_execution.call_count == 1
