"""Privileged runtime automation under disposable tenant transactions and AWS doubles."""

# ruff: noqa: F811
import json
from datetime import timedelta
from io import StringIO
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
from api.models import DiscoveryEvent, DiscoveryRuntime
from botocore.exceptions import ClientError
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from data_discovery import lifecycle, managed
from data_discovery.onboarding import encode
from django.core.management import call_command
from django.core.management.base import CommandError
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .test_discovery_onboarding import approve, attrs, proposal
from .test_discovery_runtime import inventory, platform, send  # noqa: F401

pytestmark = pytest.mark.django_db


def failure(code):
    return ClientError(
        {"Error": {"Code": code, "Message": "private-error-text"}}, "stub"
    )


@pytest.fixture
def ops(platform, settings, monkeypatch, tmp_path):
    p = platform
    p.reviewer = Ed25519PrivateKey.generate()
    settings.DISCOVERY_AUTOMATION_PUBLIC_KEY = (
        p.reviewer.public_key().public_bytes_raw().hex()
    )
    settings.DISCOVERY_RUNTIME_AUTOMATION = True
    p.file = tmp_path / "runtime.json"
    p.file.write_text(json.dumps(p.template))
    p.sts, p.iam = Mock(), Mock()
    p.sts.get_caller_identity.return_value = {"Account": p.doc["account"]}
    p.iam.get_role.side_effect = failure("NoSuchEntity")
    original = managed.client

    def client(service, region):
        return {"sts": p.sts, "iam": p.iam}.get(service) or original(service, region)

    monkeypatch.setattr(managed, "client", client)
    p.cf.create_stack.return_value = {"StackId": p.stack["StackId"]}
    return p


def command(
    p,
    action="provision",
    *,
    approve=None,
    tenant=None,
    binding=None,
    extra=None,
    watch=False,
):
    payload = {"release": p.release} if action == "provision" else {}
    args = [
        action,
        "--tenant",
        str(tenant or p.tenant),
        "--binding",
        str(binding or p.uid),
    ]
    if watch:
        args.append("--watch")
    if action == "provision":
        args.extend(("--template", str(p.file)))
    if approve is not None:
        payload["approval"] = approve
        args.append("--apply")
    stream = StringIO()
    with patch("sys.stdin", StringIO(json.dumps(payload | (extra or {})))):
        call_command("discovery_runtime", *args, stdout=stream)
    return json.loads(stream.getvalue())


def sign(p, doc):
    return {
        "plan": doc,
        "signature": p.reviewer.sign(
            b"ostya-discovery-automation-v1:" + encode(doc)
        ).hex(),
    }


def approved(p, action="provision"):
    return sign(p, command(p, action))


def disconnect(p):
    assert send(p.api, "disconnect", source=str(p.source.pk)).status_code == 200


def test_preview_and_separate_authority(ops, settings):
    p = ops
    doc = command(p)
    assert doc["operation"] == "provision" and doc["binding"] == str(p.uid)
    assert doc["stack"] == p.doc["stack"]
    assert p.doc["parameters"]["CallbackRoute"] not in json.dumps(doc)
    assert not p.sts.mock_calls and not p.cf.mock_calls
    for invalid in [
        p.release,
        {},
        sign(p, doc | {"tenant": str(uuid4())}),
        sign(p, doc | {"operation": "deprovision"}),
        sign(p, doc | {"expires": timezone.now().isoformat()}),
    ]:
        with pytest.raises(CommandError):
            command(p, approve=invalid)
    settings.DISCOVERY_RUNTIME_AUTOMATION = False
    with pytest.raises(CommandError):
        command(p, approve=sign(p, doc))
    assert not p.sts.mock_calls and not p.cf.mock_calls


def test_provision_reconciles_without_activating(ops):
    p = ops
    signed = approved(p)
    p.stack["StackStatus"] = "CREATE_IN_PROGRESS"
    assert command(p, approve=signed)["state"] == "CREATING"
    assert command(p, approve=signed)["state"] == "CREATING"
    p.cf.create_stack.assert_called_once()
    opts = p.cf.create_stack.call_args.kwargs
    assert opts["StackName"] == p.doc["stack"]
    assert json.loads(opts["TemplateBody"]) == p.template
    assert opts["Capabilities"] == ["CAPABILITY_NAMED_IAM"]
    assert opts["OnFailure"] == "ROLLBACK"
    assert {
        x["ParameterKey"]: x["ParameterValue"] for x in opts["Parameters"]
    } == p.doc["parameters"]
    assert not DiscoveryRuntime.objects.exists()
    p.stack["StackStatus"] = "CREATE_COMPLETE"
    assert command(p, approve=signed)["state"] == "VERIFIED"
    assert command(p, approve=signed)["state"] == "VERIFIED"
    assert DiscoveryRuntime.objects.count() == 1 and not p.source.enabled
    assert not p.source.validated and not p.source.runs.exists()
    p.cf.create_stack.assert_called_once()
    assert p.doc["parameters"]["CallbackRoute"] not in str(
        list(DiscoveryEvent.objects.values_list("detail", flat=True))
    )
    p.cycle()
    assert p.probe().status_code == 400
    p.handoff()
    assert p.probe().status_code == 202


def test_manual_revocation_cannot_bypass_managed_evidence(ops):
    p = ops
    disconnect(p)
    with pytest.raises(CommandError):
        lifecycle.retired_binding(p.tenant, str(p.uid), "confirm-revoked")
    assert p.source.grant_pending


def step(p, action):
    return command(p, action, approve=approved(p, action))


def use_customer(p):
    p.sts.get_caller_identity.return_value = {"Account": "222222222222"}


def test_active_runtime_drains_and_waits_for_iam_evidence(ops):
    p = ops
    p.register()
    p.cycle()
    p.handoff()
    assert p.probe().status_code == 202
    p.launch()
    disconnect(p)
    assert not p.source.enabled and p.source.grant_pending
    with pytest.raises(CommandError):
        command(p, "deprovision")
    p.cf.delete_stack.assert_not_called()
    p.sfn.describe_execution.return_value = {"status": "ABORTED"}
    p.task["lastStatus"] = "STOPPED"
    p.task["containers"][0]["exitCode"] = 1
    p.ecs.list_tasks.return_value = {"taskArns": []}
    with pytest.raises(ValidationError):
        p.cycle()
    assert p.source.runs.get().state == "CANCELLED"
    permit = approved(p, "deprovision")
    assert permit["plan"]["stack_id"] == p.stack["StackId"]
    for _ in range(2):
        assert command(p, "deprovision", approve=permit)["state"] == "DELETING"
    p.cf.delete_stack.assert_called_once()
    assert p.cf.delete_stack.call_args.kwargs["StackName"] == p.stack["StackId"]
    with pytest.raises(CommandError):
        command(p, "check-reader")
    p.stack["StackStatus"] = "DELETE_COMPLETE"
    p.iam.get_role.side_effect = None
    assert command(p, "deprovision", approve=permit)["state"] == "WORKER_PRESENT"
    p.iam.get_role.side_effect = failure("NoSuchEntity")
    assert command(p, "deprovision", approve=permit)["state"] == "PLATFORM_RETIRED"
    assert p.iam.get_role.call_args.kwargs["RoleName"] == p.doc["worker"].split("/")[-1]
    with pytest.raises(CommandError):
        step(p, "check-reader")
    use_customer(p)
    p.iam.get_role.side_effect = failure("AccessDenied")
    with pytest.raises(CommandError) as exc:
        step(p, "check-reader")
    assert "private-error-text" not in str(exc.value)
    assert not DiscoveryEvent.objects.filter(action="READER_ABSENT").exists()
    p.iam.get_role.side_effect = failure("NoSuchEntity")
    old = approved(p, "check-reader")
    result = command(p, "check-reader", approve=old)
    assert result["state"] == "SESSION_WAIT"
    assert p.iam.get_role.call_args.kwargs["RoleName"] == old["plan"]["reader"]
    with pytest.raises(CommandError):
        command(p, "check-reader", approve=old)
    assert p.source.grant_pending
    at = timezone.now()
    with patch("django.utils.timezone.now", return_value=at + timedelta(hours=12)):
        assert step(p, "check-reader")["state"] == "SESSION_WAIT"
    with patch("django.utils.timezone.now", return_value=at + timedelta(hours=13)):
        assert step(p, "check-reader")["state"] == "REVOKED"
    assert not p.source.grant_pending and p.source.grant.state == "revoked"
    assert DiscoveryEvent.objects.filter(action="REVOCATION_VERIFIED").count() == 1
    p.iam.delete_role.assert_not_called()


def test_reappearing_role_restarts_observation_and_blocks_reapproval(ops):
    p = ops
    disconnect(p)
    assert step(p, "deprovision")["state"] == "PLATFORM_RETIRED"
    p.cf.delete_stack.assert_not_called()
    use_customer(p)
    assert step(p, "check-reader")["state"] == "SESSION_WAIT"
    now = timezone.now()
    with patch("django.utils.timezone.now", return_value=now + timedelta(hours=1)):
        p.iam.get_role.side_effect = None
        assert step(p, "check-reader")["state"] == "READER_PRESENT"
    with patch("django.utils.timezone.now", return_value=now + timedelta(hours=13)):
        p.iam.get_role.side_effect = failure("NoSuchEntity")
        assert step(p, "check-reader")["state"] == "SESSION_WAIT"
        assert p.source.grant_pending
    with patch("django.utils.timezone.now", return_value=now + timedelta(hours=26)):
        assert step(p, "check-reader")["state"] == "REVOKED"
    second = attrs(proposal(p.api, p.source.resource))
    assert second["revision"] == 2
    attrs(approve(p.api, second))
    assert p.source.grant.state == "revoked"


def test_no_customer_or_cross_tenant_mutations(ops, settings):
    p = ops
    permit = approved(p)
    with pytest.raises(CommandError):
        command(p, approve=permit, tenant=uuid4())
    with pytest.raises(CommandError):
        command(p, approve=permit, binding=uuid4())
    with pytest.raises(CommandError):
        command(p, approve=permit, extra={"RoleARN": "unexpected"})
    p.file.write_text(json.dumps(p.template | {"Description": "different"}))
    with pytest.raises(CommandError):
        command(p, approve=permit)
    p.file.write_text(json.dumps(p.template))
    assert not p.sts.mock_calls
    use_customer(p)
    with pytest.raises(CommandError):
        command(p, approve=permit)
    assert not p.cf.mock_calls
    settings.DISCOVERY_AUTOMATION_PUBLIC_KEY = settings.DISCOVERY_RELEASE_PUBLIC_KEY
    p.reviewer = p.signer
    with pytest.raises(CommandError):
        command(p, approve=approved(p))
    assert not p.cf.mock_calls


def test_lost_create_response_requires_matching_cloudformation_event(ops):
    p = ops
    permit = approved(p)
    p.cf.create_stack.side_effect = failure("RequestTimeout")
    with pytest.raises(CommandError):
        command(p, approve=permit)
    issued = p.cf.create_stack.call_args.kwargs["ClientRequestToken"]
    root = {
        "StackId": p.stack["StackId"],
        "ResourceType": "AWS::CloudFormation::Stack",
        "LogicalResourceId": p.doc["stack"],
        "ResourceStatus": "CREATE_IN_PROGRESS",
        "ClientRequestToken": "foreign",
    }
    p.cf.describe_stack_events.return_value = {"StackEvents": [root]}
    with pytest.raises(CommandError):
        command(p, approve=permit)
    root["ClientRequestToken"] = issued
    assert command(p, approve=permit)["state"] == "IDENTIFIED"
    assert command(p, approve=permit)["state"] == "VERIFIED"
    p.cf.create_stack.assert_called_once()
    assert (
        len(
            set(
                DiscoveryEvent.objects.filter(action="STACK_IDENTIFIED").values_list(
                    "id", flat=True
                )
            )
        )
        == 1
    )


def test_retirement_recovers_create_without_deleting_by_name(ops):
    p = ops
    permit = approved(p)
    p.cf.create_stack.side_effect = failure("RequestTimeout")
    with pytest.raises(CommandError):
        command(p, approve=permit)
    disconnect(p)
    with pytest.raises(CommandError):
        command(p, approve=permit)
    issued = p.cf.create_stack.call_args.kwargs["ClientRequestToken"]
    p.cf.describe_stack_events.return_value = {
        "StackEvents": [
            {
                "StackId": p.stack["StackId"],
                "ResourceType": "AWS::CloudFormation::Stack",
                "LogicalResourceId": p.doc["stack"],
                "ResourceStatus": "CREATE_IN_PROGRESS",
                "ClientRequestToken": issued,
            }
        ]
    }
    delete = approved(p, "deprovision")
    assert command(p, "deprovision", approve=delete)["state"] == "REVIEW_STACK_ID"
    with pytest.raises(CommandError):
        command(p, "deprovision", approve=delete)
    p.cf.delete_stack.assert_not_called()
    assert step(p, "deprovision")["state"] == "DELETING"
    assert p.cf.delete_stack.call_args.kwargs["StackName"] == p.stack["StackId"]


@pytest.mark.parametrize(
    "drift",
    ["RoleARN", "ParentId", "StackId", "EnableTerminationProtection", "StackStatus"],
)
def test_stack_drift_prevents_removal(ops, drift):
    p = ops
    p.register()
    disconnect(p)
    p.stack[drift] = "unexpected"
    with pytest.raises(CommandError):
        step(p, "deprovision")
    p.cf.delete_stack.assert_not_called()
    assert p.source.grant_pending


def test_rollback_and_changed_stack_id_cannot_register(ops):
    p = ops
    permit = approved(p)
    assert command(p, approve=permit)["state"] == "CREATING"
    p.stack["StackStatus"] = "ROLLBACK_COMPLETE"
    assert command(p, approve=permit)["state"] == "FAILED"
    assert not DiscoveryRuntime.objects.exists()
    p.stack.update(StackStatus="CREATE_COMPLETE", StackId=p.stack["StackId"] + "-other")
    with pytest.raises(CommandError):
        command(p, approve=permit)
    assert not DiscoveryRuntime.objects.exists()
    p.cf.create_stack.assert_called_once()


def test_pending_customer_view_is_scoped_and_excludes_private_coordinates(ops):
    from django.urls import reverse

    p = ops
    disconnect(p)

    def status():
        response = p.api.get(reverse("discovery-list"))
        assert response.status_code == 200
        return response.json()["data"][0]["attributes"]["scope"]["transition"]

    assert status()["state"] == "retiring"
    assert step(p, "deprovision")["state"] == "PLATFORM_RETIRED"
    assert status() == {
        "state": "remove_reader",
        "stack": "OstyaDiscoveryReader-" + p.uid.hex,
    }
    export = p.api.get(reverse("discovery-export"))
    assert export.status_code == 200 and b"OstyaDiscoveryReader" not in export.content
    use_customer(p)
    p.iam.get_role.side_effect = None
    assert step(p, "check-reader")["state"] == "READER_PRESENT"
    assert status()["state"] == "reader_present"
    p.iam.get_role.side_effect = failure("NoSuchEntity")
    wait = step(p, "check-reader")
    assert status() == {"state": "session_wait", "after": wait["after"]}


def test_watch_finishes_after_verification(ops):
    p = ops
    with patch("api.management.commands.discovery_runtime.time.sleep") as sleep:
        assert command(p, approve=approved(p), watch=True)["state"] == "VERIFIED"
        sleep.assert_called_once_with(15)
    p.cf.create_stack.assert_called_once()


@pytest.mark.parametrize("change", ["template", "parameters"])
def test_deletion_rechecks_original_stack(ops, change):
    p = ops
    p.register()
    disconnect(p)
    if change == "template":
        p.template["Description"] = "unapproved replacement"
    else:
        p.stack["Parameters"][0]["ParameterValue"] = "altered"
    with pytest.raises(CommandError):
        step(p, "deprovision")
    p.cf.delete_stack.assert_not_called()


def test_explicit_refusal_cannot_start_another_stack_or_block_safe_retirement(ops):
    p = ops
    permit = approved(p)
    p.cf.create_stack.side_effect = ClientError(
        {
            "Error": {"Code": "AccessDenied"},
            "ResponseMetadata": {"HTTPStatusCode": 403, "RetryAttempts": 0},
        },
        "CreateStack",
    )
    for _ in range(2):
        assert command(p, approve=permit)["state"] == "FAILED"
    p.cf.create_stack.assert_called_once()
    disconnect(p)
    assert step(p, "deprovision")["state"] == "PLATFORM_RETIRED"
    p.cf.delete_stack.assert_not_called()
    assert p.source.grant_pending


def test_delete_waits_for_creation_and_never_treats_absent_stack_as_completion(ops):
    p = ops
    assert step(p, "provision")["state"] == "CREATING"
    disconnect(p)
    p.stack["StackStatus"] = "CREATE_IN_PROGRESS"
    assert step(p, "deprovision")["state"] == "WAIT_STACK"
    p.cf.delete_stack.assert_not_called()
    p.cf.describe_stacks.side_effect = failure("ValidationError")
    with pytest.raises(CommandError):
        step(p, "deprovision")
    assert not DiscoveryEvent.objects.filter(action="PLATFORM_RETIRED").exists()


def test_same_name_replacement_between_observation_and_registration(ops):
    from copy import deepcopy

    p = ops
    permit = approved(p)
    assert command(p, approve=permit)["state"] == "CREATING"
    changed = deepcopy(p.stack)
    changed["StackId"] += "-replacement"
    p.cf.describe_stacks.side_effect = [{"Stacks": [p.stack]}, {"Stacks": [changed]}]
    with pytest.raises(CommandError):
        command(p, approve=permit)
    assert not DiscoveryRuntime.objects.exists()


def test_disconnect_during_account_check_cancels_creation(ops):
    p = ops
    permit = approved(p)

    def stop():
        disconnect(p)
        return {"Account": p.doc["account"]}

    p.sts.get_caller_identity.side_effect = stop
    with pytest.raises(CommandError):
        command(p, approve=permit)
    p.cf.create_stack.assert_not_called()
    assert not DiscoveryEvent.objects.filter(action="STACK_CREATE_REQUESTED").exists()
