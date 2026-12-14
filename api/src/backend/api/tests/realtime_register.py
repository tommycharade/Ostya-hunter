"""Synthetic queue, lookup and scoped evidence for the monitor integration tests.

Only the customer journey uses the real targeted reader with stubbed AWS responses.
Setup calls the trusted completion boundary with fixture outcomes. It never proves
live queue transport, cloud configuration, or production activation.
"""

import json
from datetime import timedelta
from unittest.mock import Mock

from api.db_utils import rls_transaction
from api.models import (
    AlertNotice,
    MonitorIssue,
    MonitorObservation,
    RealtimeAttempt,
    RealtimeReceipt,
)
from api.realtime import catalog, dispatch, service, worker
from api.tests.test_realtime import ACCOUNT, history, identity, pack, raw
from api.tests.test_realtime_global import examples
from django.utils import timezone

REGIONS = (
    "ap-northeast-1",
    "ap-northeast-2",
    "ap-northeast-3",
    "ap-south-1",
    "ap-southeast-1",
    "ap-southeast-2",
    "ca-central-1",
    "eu-central-1",
    "eu-north-1",
    "eu-west-1",
    "eu-west-2",
    "eu-west-3",
    "sa-east-1",
    "us-east-1",
    "us-east-2",
    "us-west-1",
    "us-west-2",
)


GLOBAL_EXAMPLES = {
    op: (req, res, proof, state) for op, req, res, proof, state in examples()
}


def synthesize(name, region, stamp):
    """Create inputs for the register contract, without contacting AWS."""
    key = "8bec3427-3333-4000-8000-1a90115279de"
    arn = f"arn:aws:kms:{region}:{ACCOUNT}:key/{key}"
    spec = catalog.OPERATIONS[name]
    data = raw(name, spec["source"].split(".")[0], region=region)
    req = {
        "bucketName": "regression-bucket",
        "groupId": "sg-0ab",
        "name": "testtrail",
        "configurationRecorderName": "testconfig",
        "keyId": key,
        "dBInstanceIdentifier": "testdb",
        "userName": "example",
        "groupName": "example",
        "roleName": "example",
        "policyName": "testpolicy",
        "flowLogIdSet": {"items": [{"flowLogId": "fl-123"}]},
        "resourceIdSet": {"items": [{"resourceId": "vpc-123"}]},
        "id": "example",
    }
    res = {}
    if name == "CreateVolume":
        res = {"volumeId": "vol-123"}
    if name == "RunInstances":
        res = {"instancesSet": {"items": [{"instanceId": "i-047"}]}}
    state, proof = "PASS", None
    if name in GLOBAL_EXAMPLES:
        req, res, proof, state = GLOBAL_EXAMPLES[name]
    elif name == "ConsoleLogin":
        req, res = {}, {"ConsoleLogin": "Success"}
    elif name == "AssumeRole":
        req, res = (
            {},
            {
                "assumedRoleUser": {
                    "arn": f"arn:aws:sts::{ACCOUNT}:assumed-role/test/session"
                }
            },
        )
    elif name == "GetFederationToken":
        req, res = (
            {},
            {"federatedUser": {"arn": f"arn:aws:sts::{ACCOUNT}:federated-user/test"}},
        )
    elif name in ("EnableKey", "DisableKey"):
        enabled = name == "EnableKey"
        state = "PASS" if enabled else "FAIL"
        res = {"keyId": arn}
        proof = {
            "KeyId": key,
            "Arn": arn,
            "KeyManager": "CUSTOMER",
            "AWSAccountId": ACCOUNT,
            "Enabled": enabled,
            "KeyState": "Enabled" if enabled else "Disabled",
        }
    elif name == "UpdateWebACL":
        req = {"name": "test", "id": key, "scope": "CLOUDFRONT"}
        proof = {
            "Name": "test",
            "Id": key,
            "ARN": f"arn:aws:wafv2:{region}:{ACCOUNT}:global/webacl/test/{key}",
            "Rules": [{"Name": "test"}],
        }
    elif name == "PutRolePolicy":
        proof = {
            "RoleName": "example",
            "PolicyName": "testpolicy",
            "Account": ACCOUNT,
            "PolicyDocument": {
                "Statement": [{"Effect": "Deny", "Action": "*", "Resource": "*"}]
            },
        }
    elif spec["decision"] == "check":
        keys = {
            path.split(".")[1]
            for path in spec["path"].split("|")
            if path.startswith("requestParameters.")
        }
        req = {k: v for k, v in req.items() if k in keys}
    data.update(
        requestID="1234567890123",
        requestParameters=req,
        responseElements=res,
        eventTime=stamp.isoformat(),
    )
    queue = pack(data)
    if name == "ConsoleLogin":
        queue = queue.replace(
            "AWS API Call via CloudTrail", "AWS Console Sign In via CloudTrail"
        )
    return queue, history(data), proof, state


def full_register(c):
    """Exercise the unmodified gate, then drain activity before the two-resource journey."""
    now = timezone.now()
    ts = int(now.timestamp())
    mappings = sorted((r, n) for r in REGIONS for n in catalog.expected(r))
    assert len(REGIONS) == 17 and len(mappings) == 615
    assert (
        sum(catalog.OPERATIONS[op]["service"] in catalog.GLOBAL for _, op in mappings)
        == 139
    )
    c.policy.update(activity=["AssumeRole", "ConsoleLogin", "GetFederationToken"])
    with rls_transaction(str(c.tenant_id)):
        c.save()
    c = service.refresh(
        c,
        identity(),
        [{"RegionName": r, "OptInStatus": "opt-in-not-required"} for r in REGIONS],
        ts - 3600,
    )
    for r in REGIONS:
        service.feed_status(c, r, ts, {"observed": ts, "healthy": True})
    with rls_transaction(str(c.tenant_id)):
        c.refresh_from_db()
        assert not dispatch.ready(c)
    last = None
    for region, name in mappings:
        spec = catalog.OPERATIONS[name]
        queue, duplicate, proof, state = synthesize(
            name, region, now - timedelta(seconds=120)
        )
        # The health check is the exact per-region reader session on SQS.
        # Other movements in the account can never replace this handshake.
        if name == "AssumeRole":
            raw = json.loads(queue)["detail"]
            service.expect_probe(
                c,
                region,
                raw["requestID"],
                raw["responseElements"]["assumedRoleUser"]["arn"],
                ts - 120,
            )
        e = service.receive(c, region, "lookup", duplicate, ts)
        assert e and e.decision == spec["decision"], (name, region, e and e.decision)
        if name == "AssumeRole" and region == "us-east-1":
            last = (region, queue, e.pk)
        else:
            assert service.receive(c, region, "queue", queue, ts).pk == e.pk
        if e.decision == "check":
            if name in catalog.CHECKS:
                proof = {
                    e.targets[0]: dict(
                        proof,
                        account=ACCOUNT,
                        target=e.targets[0],
                        prior_target=e.targets[0],
                    )
                }
            assert service.complete(
                c,
                e.pk,
                operation=name,
                region=region,
                targets=e.targets,
                check=spec["check"],
                version=spec["version"],
                outcome=state,
                now=ts,
                observation=proof,
            )
    with rls_transaction(str(c.tenant_id)):
        c.refresh_from_db()
        before = service.report(c, ts)
        assert before["state"] == "Degraded"
        assert [item["region"] for item in before["regions"] if not item["feed"]] == [
            "us-east-1"
        ]
        assert before["qualification"]["qualified"] == 615
        assert not any(item["missing"] for item in before["regions"])
        assert AlertNotice.objects.count() == 0
    assert last is not None
    home, message, receipt_id = last
    assert service.receive(c, home, "queue", message, ts).pk == receipt_id
    with rls_transaction(str(c.tenant_id)):
        c.refresh_from_db()
        assert RealtimeAttempt.objects.count() == 1230
        assert RealtimeReceipt.objects.filter(completed=True).count() == 564
        assert RealtimeReceipt.objects.filter(decision="activity").count() == 51
        assert dispatch.ready(c)
        assert service.report(c, ts + 901)["state"] == "Degraded"
        assert service.report(c, ts + 86401)["state"] == "Degraded"
    # Recovering one regional feed invalidates all-account readiness even if
    # all corresponding proof records are still recent.
    for healthy in (False, True):
        service.feed_status(
            c, "eu-west-3", ts, {"observed": ts, "recovering": not healthy}
        )
        with rls_transaction(str(c.tenant_id)):
            c.refresh_from_db()
            assert dispatch.ready(c) is healthy
    activity_session = Mock()
    assert worker.consume(c, activity_session, limit=51) == 0
    activity_session.client.assert_not_called()
    with rls_transaction(str(c.tenant_id)):
        assert MonitorObservation.objects.filter(status="ACTIVITY").count() == 51
        assert not MonitorIssue.objects.filter(opened=True).exists()
        assert not AlertNotice.objects.exists()
    return c


def capture_send(monkeypatch, delivery):
    """Capture rendered mail at the SES SDK boundary on an isolated network."""
    session = Mock()
    transport = session.return_value.client.return_value
    transport.send_email.return_value = {"MessageId": "test-only"}
    monkeypatch.setattr(delivery.boto3.session, "Session", session)
    monkeypatch.setenv("OSTYA_ALERT_FROM", "monitor@example.invalid")
    monkeypatch.setenv("OSTYA_ALERT_SES_REGION", "eu-west-2")
    sender = Mock(wraps=delivery.send)
    monkeypatch.setattr(delivery, "send", sender)
    return transport, sender
