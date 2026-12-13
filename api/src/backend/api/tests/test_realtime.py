"""Coverage contract for the monitor-only Ostya Realtime pipeline."""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from api.realtime.catalog import GLOBAL, OPERATIONS, classify, expected
from api.realtime.coverage import discovery, matrix, recover

REGION = "eu-west-2"
GLOBAL_HOME = "us-east-1"
ACCOUNT = "123456789012"
NOW = 1800000000


def identity():
    return {
        "Account": ACCOUNT,
        "Arn": f"arn:aws:sts::{ACCOUNT}:assumed-role/reader/ostya",
        "UserId": "ABC:ostya",
    }


def raw(name="RunInstances", source="ec2", region=REGION):
    return {
        "eventID": str(uuid4()),
        "recipientAccountId": ACCOUNT,
        "eventSource": source + ".amazonaws.com",
        "eventName": name,
        "awsRegion": region,
        "eventTime": datetime.fromtimestamp(NOW - 2, UTC).isoformat(),
        "requestParameters": {},
        "responseElements": {
            "instancesSet": {"items": [{"instanceId": "i-01"}, {"instanceId": "i-02"}]}
        },
    }


def inv(regions=(REGION, GLOBAL_HOME), previous=None, now=NOW):
    return discovery(
        previous or {},
        ACCOUNT,
        "aws",
        identity(),
        [{"RegionName": r, "OptInStatus": "opted-in"} for r in regions],
        now,
    )


def test_inventory_and_scope_changes():
    old = inv()
    assert old["regions"] == sorted([REGION, GLOBAL_HOME])
    assert inv(previous=old)["revision"] == old["revision"]
    assert inv([REGION], old)["revision"] != old["revision"]
    for change in [
        {"Account": "000000000000"},
        {"Arn": "arn:aws-cn:iam::123456789012:root"},
    ]:
        with pytest.raises(ValueError):
            discovery(old, ACCOUNT, "aws", {**identity(), **change}, [], NOW)
    assert matrix(old, {}, [], NOW + 86401)["state"] == "Degraded"


def test_classifier_never_equates_a_match_with_a_check():
    event = raw()
    result = classify(event, ACCOUNT, REGION, NOW)
    assert result["targets"] == ["i-01", "i-02"] and result["decision"] == "check"
    assert (
        classify({**event, "responseElements": None}, ACCOUNT, REGION, NOW)["decision"]
        == "rescan"
    )
    assert (
        classify({**event, "errorCode": "Denied"}, ACCOUNT, REGION, NOW)["decision"]
        == "denied"
    )
    for change in [
        {"awsRegion": GLOBAL_HOME},
        {"recipientAccountId": "000000000000"},
        {"eventSource": "iam.amazonaws.com"},
        {"eventID": ""},
        {"eventTime": "not-time"},
    ]:
        with pytest.raises(ValueError):
            classify({**event, **change}, ACCOUNT, REGION, NOW)
    login = classify(
        {
            **raw("ConsoleLogin", "signin"),
            "responseElements": {"ConsoleLogin": "Success"},
        },
        ACCOUNT,
        REGION,
        NOW,
    )
    assert login["decision"] == "activity"
    with pytest.raises(ValueError):
        classify(raw("CreateAccessKey", "iam"), ACCOUNT, REGION, NOW)
    assert "CreateAccessKey" in expected(GLOBAL_HOME)
    assert "CreateAccessKey" not in expected(REGION)
    assert {"iam", "signin", "s3-account"} <= GLOBAL.keys()


def test_templates_cover_original_contract():
    root = Path("/code/permissions/templates")
    if not root.exists():
        root = Path(__file__).resolve().parents[5] / "permissions/templates"
    import re

    upstream = (
        (root / "terraform/realtime-feed/main.tf")
        .read_text()
        .split("event_names = [")[1]
        .split("]")[0]
    )
    legacy = set(re.findall(r'"(\w+)"', upstream))
    other = (
        (root / "cloudformation/prowler-realtime-feed.yml")
        .read_text()
        .split("eventName:")[1]
        .split("Targets:")[0]
    )
    assert len(legacy) == 24 and legacy == set(re.findall(r"- (\w+)", other))
    assert legacy <= OPERATIONS.keys()
    for path in ["feed.json", "main.tf.json"]:
        template = json.loads((root / "ostya-realtime" / path).read_text())
        encoded = json.dumps(template)
        assert "ProwlerScan" not in encoded and "sts:ExternalId" in encoded
        assert "aws:SourceArn" in encoded and "aws:SourceAccount" in encoded
        assert all(name in encoded for name in OPERATIONS)


def pack(data):
    return json.dumps(
        {
            "detail": data,
            "source": "aws." + data["eventSource"].split(".")[0],
            "detail-type": "AWS API Call via CloudTrail",
            "region": data["awsRegion"],
            "account": data["recipientAccountId"],
        }
    )


def history(data):
    return {
        "CloudTrailEvent": json.dumps(data),
        "EventId": data["eventID"],
        "EventName": data["eventName"],
    }


def connection_for(factory, tenant):
    from api.db_utils import rls_transaction
    from api.realtime import service

    with rls_transaction(str(tenant.id)):
        p = factory(tenant=tenant, uid=ACCOUNT, connected=True)
    c = service.onboard(tenant.pk, p.pk, ACCOUNT, uuid4(), {})
    return service.refresh(
        c,
        identity(),
        [
            {"RegionName": r, "OptInStatus": "opt-in-not-required"}
            for r in (REGION, GLOBAL_HOME)
        ],
        NOW - 100,
    )


@pytest.mark.django_db
def test_provider_scope(authenticated_client, provider_factory, tenants_fixture):
    from api.models import Provider
    from api.realtime import service

    a, b = [connection_for(provider_factory, t) for t in tenants_fixture[:2]]
    with pytest.raises(Provider.DoesNotExist):
        service.onboard(a.tenant_id, b.provider_id, ACCOUNT, uuid4(), {})
    path = "/api/v1/realtime/coverage"
    response = authenticated_client.get(path)
    assert response.status_code == 200, response.content[:140]
    assert [row["id"] for row in response.json()["data"]] == [str(a.provider_id)]
    assert (
        str(a.binding) not in response.content.decode()
        and ACCOUNT not in response.content.decode()
    )
    assert authenticated_client.post(path).status_code in (403, 405)
    assert authenticated_client.get(path + "/" + str(b.provider_id)).status_code == 404
    c = service.refresh(a, {}, [], NOW, "ec2:DescribeRegions denied")
    assert service.report(c, NOW)["state"] == "Degraded"
    with pytest.raises(ValueError):
        service.receive(c, REGION, "queue", pack(raw()), NOW)
    assert len(c.inventory["regions"]) == 2
    c = service.refresh(
        c,
        identity(),
        [
            {"RegionName": r, "OptInStatus": "opted-in"}
            for r in (REGION, GLOBAL_HOME, "eu-west-3")
        ],
        NOW + 2,
    )
    assert c.inventory["revision"] > a.inventory["revision"]
    assert all(x["state"] == "Pending" for x in service.report(c, NOW + 2)["regions"])


@pytest.mark.django_db(transaction=True)
def test_concurrent_transport_ack_and_replay(
    provider_factory, tenants_fixture, monkeypatch
):
    from api.db_utils import rls_transaction
    from api.models import RealtimeAttempt, RealtimeReceipt
    from api.realtime import service
    from django.db import connections

    a, b = [connection_for(provider_factory, t) for t in tenants_fixture[:2]]
    data = raw()
    data["tenant_id"] = str(b.tenant_id)
    ack = []

    def receive(i):
        try:
            return (
                service.receive(
                    a, REGION, "queue", pack(data), NOW, lambda: ack.append(i)
                )
                if i % 2
                else service.receive(a, REGION, "lookup", history(data), NOW)
            ).pk
        finally:
            connections.close_all()

    with ThreadPoolExecutor(max_workers=4) as pool:
        keys = list(pool.map(receive, range(6)))
    assert len(set(keys)) == 1 and len(ack) == 3
    other = service.receive(b, REGION, "lookup", history(data), NOW)
    assert other.pk != keys[0] and not other.via_queue
    with rls_transaction(str(a.tenant_id)):
        assert RealtimeReceipt.objects.get(connection=a).via_queue
        assert RealtimeAttempt.objects.filter(connection=a).count() == 6
    args = {
        "operation": "RunInstances",
        "region": REGION,
        "check": OPERATIONS["RunInstances"]["check"],
        "version": "1",
        "targets": ["i-01", "i-02"],
        "now": NOW,
        "outcome": "FAIL",
    }
    with pytest.raises(ValueError):
        service.complete(a, keys[0], **{**args, "targets": ["i-01"]})
    with pytest.raises(RealtimeReceipt.DoesNotExist):
        service.complete(b, keys[0], **args)
    assert service.complete(a, keys[0], **args)
    assert not service.complete(a, keys[0], **args)
    second = raw()

    def crash(*args, **kwargs):
        raise RuntimeError("interrupted")

    with monkeypatch.context() as mp:
        mp.setattr(RealtimeAttempt.objects, "create", crash)
        with pytest.raises(RuntimeError):
            service.receive(
                a, REGION, "queue", pack(second), NOW, lambda: ack.append(7)
            )
    with rls_transaction(str(a.tenant_id)):
        assert not RealtimeReceipt.objects.filter(
            connection=a, event=second["eventID"]
        ).exists()
    assert 7 not in ack
    with pytest.raises(RuntimeError):
        service.receive(a, REGION, "queue", pack(second), NOW, crash)
    again = service.receive(a, REGION, "lookup", history(second), NOW)
    assert again.via_queue and not again.completed
    for bad in (
        "bad",
        pack({**data, "eventID": None}),
        pack({**data, "eventSource": "not-cloud.amazonaws.com"}),
        pack({**data, "awsRegion": GLOBAL_HOME}),
        pack({**data, "responseElements": None}),
    ):
        assert not service.receive(a, REGION, "queue", bad, NOW)
    with rls_transaction(str(a.tenant_id)):
        assert (
            RealtimeAttempt.objects.filter(connection=a, status="quarantined").count()
            == 5
        )
        assert RealtimeReceipt.objects.filter(connection=a).count() == 2


def test_recovery_windows_tokens_and_budget():
    saved = []
    seen = set()

    def page(start, end, token):
        return (
            {"Events": [start, end], "NextToken": "p2"}
            if not token
            else {"Events": [start + 1, end]}
        )

    one = recover({}, NOW, 1, page, seen.add, saved.append)
    assert one["token"] == "p2" and "through" not in one

    class Expired(Exception):
        response = {"Error": {"Code": "InvalidNextTokenException"}}

    def stale(*args):
        raise Expired

    two = recover(saved[-1], NOW, 3, stale, seen.add, saved.append)
    assert two["start"] == one["start"] and "token" not in two
    three = recover(saved[-1], NOW, 25, page, seen.add, saved.append)
    assert (
        seen == {one["start"], one["start"] + 1, one["end"]}
        and three["through"] == one["end"]
    )
    overlap = recover(three, NOW + 900, 1, page, seen.add, saved.append)
    assert overlap["start"] == three["through"] - 300
    assert recover(three, NOW + 900, 1, page, seen.add, saved.append, data_events=True)[
        "gap"
    ]
    assert recover({"through": NOW - 92 * 86400}, NOW, 1, page, seen.add, saved.append)[
        "gap"
    ]

    class Throttle(Exception):
        response = {"Error": {"Code": "ThrottlingException"}}

    def busy(*args):
        raise Throttle

    assert (
        recover(three, NOW + 900, 1, busy, seen.add, saved.append)["through"]
        == three["through"]
    )


@pytest.mark.django_db
def test_cursor_repair_is_durable_and_scoped(provider_factory, tenants_fixture):
    from api.db_utils import rls_transaction
    from api.models import RealtimeReceipt
    from api.realtime import service

    c = connection_for(provider_factory, tenants_fixture[0])
    event = raw()

    def page(start, end, token):
        return (
            {"Events": [history(event)]}
            if token
            else {"Events": [history(event)], "NextToken": "p"}
        )

    first = service.repair(c, REGION, NOW, page, 1)
    assert first["token"] == "p"
    assert service.repair(c, REGION, NOW + 20, page, 1)["through"] == first["end"]
    with rls_transaction(str(c.tenant_id)):
        assert not RealtimeReceipt.objects.get(connection=c).via_queue
    assert service.receive(c, REGION, "queue", pack(event), NOW + 20).via_queue
    assert service.repair(c, REGION, NOW + 20, page, 1, data_events=True)["gap"]


def test_gate_with_reference_set(monkeypatch):
    from api.realtime.coverage import epoch

    # Reduce the register only inside this test to prove both sides of the gate.
    for k in list(OPERATIONS):
        if k not in ("RunInstances", "ConsoleLogin"):
            monkeypatch.delitem(OPERATIONS, k)
    for k in list(GLOBAL):
        if k != "signin":
            monkeypatch.delitem(GLOBAL, k)
    inventory = inv(now=NOW - 30)
    policy = {"activity": ["ConsoleLogin"]}
    current = epoch(inventory, "one", policy)
    feeds = {
        r: {"healthy": True, "epoch": current, "observed": NOW}
        for r in inventory["regions"]
    }
    events = [
        {
            "epoch": current,
            "region": r,
            "occurred": NOW - 2,
            "via_queue": True,
            "attributed": True,
            "operation": k,
            "decision": spec["decision"],
            "targets": ["i-1"],
            "checked_targets": ["i-1"],
            "checked_at": NOW,
            "check": spec["check"],
            "version": "1",
            "outcome": "PASS",
        }
        for r in feeds
        for k, spec in OPERATIONS.items()
    ]

    def gate(proofs=events, binding="one", now=NOW, config=policy, scope=inventory):
        return matrix(scope, feeds, proofs, now, binding=binding, policy=config)[
            "state"
        ]

    assert gate() == "Ready"
    for change in (
        {"version": "2"},
        {"epoch": "wrong"},
        {"attributed": False},
        {"via_queue": False},
        {"occurred": NOW - 86401},
        {"outcome": "unknown"},
        {"checked_targets": []},
    ):
        assert gate([{**events[0], **change}, *events[1:]]) == "Degraded"
    for kwargs in (
        {"binding": "other"},
        {"now": NOW + 901},
        {"config": {}},
        {"proofs": events[:-1]},
        {"scope": inv([REGION, GLOBAL_HOME, "eu-west-3"], inventory)},
        {"scope": {**inventory, "unclassified": ["unknown"]}},
    ):
        assert gate(**kwargs) == "Degraded"
    feeds[REGION]["healthy"] = False
    assert gate() == "Degraded"
    feeds[REGION]["healthy"] = True
    assert gate() == "Ready"


@pytest.mark.parametrize(
    "name,params,scope",
    [
        ("PutBucketPolicy", {"bucketName": "bucket-a"}, "bucket-a"),
        ("DeleteBucketPolicy", {"bucketName": "bucket-a"}, "bucket-a"),
        ("AttachRolePolicy", {"roleName": "role-a"}, "role-a"),
        ("DetachRolePolicy", {"roleName": "role-a"}, "role-a"),
        ("UpdateTrail", {"name": "trail"}, "trail"),
        ("StartLogging", {"name": "trail"}, "trail"),
        ("RevokeSecurityGroupIngress", {"groupId": "sg-a"}, "sg-a"),
        ("CancelKeyDeletion", {"keyId": "key-a"}, "key-a"),
        ("CreateDBInstance", {"dBInstanceIdentifier": "db-name"}, "db-name"),
        (
            "PutConfigurationRecorder",
            {"configurationRecorder": {"name": "config"}},
            "config",
        ),
        (
            "DeleteFlowLogs",
            {"flowLogIdSet": {"items": [{"flowLogId": "fl-01"}]}},
            "fl-01",
        ),
        ("EnableEbsEncryptionByDefault", {}, ACCOUNT),
    ],
)
def test_operation_recovery_fixtures(name, params, scope):
    spec = OPERATIONS[name]
    event = {
        **raw(name, spec["source"].split(".")[0], GLOBAL_HOME),
        "requestParameters": params,
        "responseElements": None,
    }
    assert classify(event, ACCOUNT, GLOBAL_HOME, NOW)["targets"] == [scope]
    assert (
        classify({**event, "errorCode": "AccessDenied"}, ACCOUNT, GLOBAL_HOME, NOW)[
            "decision"
        ]
        == "denied"
    )
    if params:
        assert (
            classify({**event, "requestParameters": {}}, ACCOUNT, GLOBAL_HOME, NOW)[
                "decision"
            ]
            == "rescan"
        )


def test_trust_and_transport_contract():
    from api.realtime.collector import check_feed, pattern, validate_identity

    role = {"arn": f"arn:aws:iam::{ACCOUNT}:role/reader", "id": "ABC"}
    validate_identity(identity(), role, ACCOUNT, "ostya")
    for changed in (
        {"Account": "999999999999"},
        {"UserId": "REPLACED:ostya"},
        {"Arn": role["arn"]},
    ):
        with pytest.raises(ValueError):
            validate_identity({**identity(), **changed}, role, ACCOUNT, "ostya")
    key = str(uuid4())
    rule = f"arn:aws:events:{REGION}:{ACCOUNT}:rule/ostya-{key}-events"
    arn = f"arn:aws:sqs:{REGION}:{ACCOUNT}:ostya-{key}-events"
    dead = arn[:-6] + "dead"
    target = {"Arn": arn, "DeadLetterConfig": {"Arn": dead}}
    event = {
        "Arn": rule,
        "State": "ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS",
        "EventPattern": json.dumps(pattern()),
    }
    attrs = {
        "QueueArn": arn,
        "SqsManagedSseEnabled": "true",
        "RedrivePolicy": json.dumps(
            {"maxReceiveCount": 5, "deadLetterTargetArn": dead}
        ),
        "Policy": json.dumps(
            {
                "Version": "2012-10-17",
                "Statement": [
                    {
                        "Effect": "Allow",
                        "Action": "sqs:SendMessage",
                        "Principal": {"Service": "events.amazonaws.com"},
                        "Resource": arn,
                        "Condition": {
                            "ArnEquals": {"aws:SourceArn": rule},
                            "StringEquals": {"aws:SourceAccount": ACCOUNT},
                        },
                    },
                    {
                        "Effect": "Deny",
                        "Principal": "*",
                        "Action": "sqs:SendMessage",
                        "Resource": arn,
                        "Condition": {"ArnNotEquals": {"aws:SourceArn": rule}},
                    },
                    {
                        "Effect": "Deny",
                        "Principal": "*",
                        "Action": [
                            "sqs:ReceiveMessage",
                            "sqs:DeleteMessage",
                            "sqs:ChangeMessageVisibility",
                        ],
                        "Resource": arn,
                        "Condition": {
                            "ArnNotEquals": {"aws:PrincipalArn": role["arn"]}
                        },
                    },
                    {
                        "Effect": "Deny",
                        "Principal": "*",
                        "Action": "sqs:*",
                        "Resource": arn,
                        "Condition": {"Bool": {"aws:SecureTransport": "false"}},
                    },
                ],
            }
        ),
    }

    def verify(**changes):
        check_feed(
            ACCOUNT,
            REGION,
            key,
            role["arn"],
            **{"attrs": attrs, "rule": event, "targets": [target], **changes},
        )

    verify()
    legacy = json.loads(attrs["Policy"])
    legacy.pop("Version")
    with pytest.raises(ValueError):
        verify(attrs={**attrs, "Policy": json.dumps(legacy)})
    for changes in (
        {"rule": {**event, "State": "DISABLED"}},
        {"attrs": {**attrs, "QueueArn": dead}},
        {"attrs": {**attrs, "Policy": "{}"}},
        {"rule": {**event, "EventPattern": "{}"}},
        {"targets": [target, target]},
    ):
        with pytest.raises(ValueError):
            verify(**changes)


def test_inventory_pagination_and_opt_in():
    from unittest.mock import Mock

    from api.realtime.collector import read_inventory

    ec2 = Mock()
    ec2.describe_regions.side_effect = [
        {
            "Regions": [{"RegionName": REGION, "OptInStatus": "opt-in-not-required"}],
            "NextToken": "x",
        },
        {
            "Regions": [
                {"RegionName": GLOBAL_HOME, "OptInStatus": "opted-in"},
                {"RegionName": "eu-west-3", "OptInStatus": "not-opted-in"},
            ]
        },
    ]
    regions = read_inventory(ec2)
    ec2.describe_regions.assert_called_with(AllRegions=True, NextToken="x")
    old = discovery({}, ACCOUNT, "aws", identity(), regions, NOW)
    assert old["regions"] == [REGION, GLOBAL_HOME]
    regions[-1]["OptInStatus"] = "opted-in"
    new = discovery(old, ACCOUNT, "aws", identity(), regions, NOW + 60)
    assert new["revision"] == old["revision"] + 1 and "eu-west-3" in new["regions"]
    ec2.describe_regions.side_effect = [{"Regions": [], "NextToken": "x"}] * 2
    with pytest.raises(ValueError):
        read_inventory(ec2)


@pytest.mark.django_db(transaction=True)
def test_fault_isolated_and_restored(provider_factory, tenants_fixture, monkeypatch):
    from unittest.mock import Mock

    from api.db_utils import rls_transaction
    from api.models import RealtimeConnection, RealtimeReceipt
    from api.realtime import collector, service

    a = connection_for(provider_factory, tenants_fixture[0])
    spec = {
        "binding": str(a.binding),
        "account": ACCOUNT,
        "provider": str(a.provider_id),
        "tenant": str(a.tenant_id),
        "external_id": "b" * 36,
        "monitor": {},
        "readers": {REGION: {}, GLOBAL_HOME: {}},
    }
    session = Mock()
    from types import SimpleNamespace

    monkeypatch.setattr(collector, "time", SimpleNamespace(time=lambda: NOW))
    session.client.return_value.describe_regions.return_value = {
        "Regions": [
            {"RegionName": r, "OptInStatus": "opted-in"} for r in (REGION, GLOBAL_HOME)
        ]
    }
    monkeypatch.setattr(collector, "assumed", lambda *args: (session, identity()))
    event = raw()
    calls = []

    def fault(c, s, r, m):
        calls.append(r)
        if r == REGION:
            raise ValueError

    monkeypatch.setattr(collector, "poll", fault)
    session.client.return_value.lookup_events.return_value = {
        "Events": [history(event)]
    }
    assert not collector.collect(spec)
    assert calls == [REGION, GLOBAL_HOME]
    with rls_transaction(str(a.tenant_id)):
        c = RealtimeConnection.objects.get(pk=a.pk)
        assert c.feeds[GLOBAL_HOME]["healthy"] and not c.feeds[REGION]["healthy"]
        assert not RealtimeReceipt.objects.get(connection=c).via_queue

    def restored(c, s, r, m):
        if r == REGION:
            service.receive(c, r, "queue", pack(event), NOW)

    monkeypatch.setattr(collector, "poll", restored)
    collector.collect(spec)
    with rls_transaction(str(a.tenant_id)):
        c = RealtimeConnection.objects.get(pk=a.pk)
        assert (
            c.feeds[REGION]["healthy"]
            and RealtimeReceipt.objects.get(connection=c).via_queue
        )
        assert service.report(c, NOW)["state"] != "Ready"


def test_full_register_blocks_missing_proofs_even_with_healthy_queues():
    from api.realtime.coverage import epoch

    scope = inv()
    feeds = {
        r: {"healthy": True, "observed": NOW, "epoch": epoch(scope, "test", {})}
        for r in scope["regions"]
    }
    table = matrix(scope, feeds, [], NOW, binding="test")
    assert table["state"] == "Degraded" and all(row["feed"] for row in table["regions"])
    for row in table["regions"]:
        assert row["required"] == len(row["missing"]) == len(expected(row["region"]))
        assert {
            "operation": "DisableKey",
            "reason": "No fresh end-to-end proof",
        } in row["missing"]
        if row["region"] == GLOBAL_HOME:
            assert {
                "operation": "UpdatePolicy",
                "reason": "No fresh end-to-end proof",
            } in row["missing"]
    assert len(table["globals"]) == len(GLOBAL)


def test_templates_have_exact_event_sets_and_no_write_role():
    from api.realtime.contracts import STATE, pattern

    root = Path("/code/permissions/templates/ostya-realtime")
    if not root.exists():
        root = (
            Path(__file__).resolve().parents[5] / "permissions/templates/ostya-realtime"
        )
    cfn = json.loads((root / "feed.json").read_text())["Resources"]
    tf = json.loads((root / "main.tf.json").read_text())["resource"]
    aws_rule = cfn["Rule"]["Properties"]
    tf_rule = tf["aws_cloudwatch_event_rule"]["feed"]
    assert aws_rule["EventPattern"] == json.loads(tf_rule["event_pattern"]) == pattern()
    assert aws_rule["State"] == tf_rule["state"] == STATE
    assert "RoleName" not in cfn["Reader"]["Properties"]
    assert (
        cfn["Feed"]["Properties"]["SqsManagedSseEnabled"]
        and tf["aws_sqs_queue"]["feed"]["sqs_managed_sse_enabled"]
    )
    for doc in (
        cfn["Reader"]["Properties"]["Policies"][0]["PolicyDocument"],
        json.loads(tf["aws_iam_role_policy"]["reader"]["policy"]),
    ):
        assert len(doc["Statement"]) == 1
        assert set(doc["Statement"][0]["Action"]) == {
            "sqs:GetQueueAttributes",
            "sqs:ReceiveMessage",
            "sqs:DeleteMessage",
            "sqs:ChangeMessageVisibility",
        }
        assert "*" not in str(doc["Statement"][0]["Resource"])


def test_runtime_policies_match_models_and_restrict_identity():
    from importlib import import_module

    from api.management.commands.agent_database import (
        IDENTITY,
        REALTIME_TABLES,
        RESTRICTED,
    )
    from api.models import (
        RealtimeAttempt,
        RealtimeConnection,
        RealtimeReceipt,
        RealtimeWindow,
    )
    from api.rls import RowLevelSecurityConstraint
    from django.db.migrations import AddConstraint

    migration = import_module("api.migrations.0127_realtime_runtime_policies").Migration
    assert REALTIME_TABLES <= RESTRICTED and not REALTIME_TABLES.intersection(IDENTITY)
    assert migration.atomic
    installed = {
        op.model_name: op.constraint.statements
        for op in migration.operations
        if isinstance(op, AddConstraint)
    }
    for model in (RealtimeConnection, RealtimeReceipt, RealtimeAttempt, RealtimeWindow):
        assert model._meta.db_table in REALTIME_TABLES
        policy = next(
            x
            for x in model._meta.constraints
            if isinstance(x, RowLevelSecurityConstraint)
        )
        assert (
            installed[model._meta.model_name]
            == policy.statements
            == ["SELECT", "INSERT", "UPDATE", "DELETE"]
        )


def test_cloudformation_installs_both_sender_policies_before_enabling_rule():
    root = Path("/code/permissions/templates/ostya-realtime")
    if not root.exists():
        root = (
            Path(__file__).resolve().parents[5] / "permissions/templates/ostya-realtime"
        )
    resources = json.loads((root / "feed.json").read_text())["Resources"]
    assert set(resources["Rule"].get("DependsOn", [])) == {"FeedPolicy", "DeadPolicy"}
    # A reference to Rule here would form a cycle and reopen the startup gap.
    expected = {
        "Fn::Sub": "arn:${AWS::Partition}:events:${AWS::Region}:${AWS::AccountId}:rule/ostya-${Binding}-events"
    }
    for name in ("FeedPolicy", "DeadPolicy"):
        document = resources[name]["Properties"]["PolicyDocument"]
        permit, reject = document["Statement"][:2]
        assert permit["Condition"]["ArnEquals"]["aws:SourceArn"] == expected
        assert reject["Condition"]["ArnNotEquals"]["aws:SourceArn"] == expected
    tf = json.loads((root / "main.tf.json").read_text())["resource"]
    target = tf["aws_cloudwatch_event_target"]["feed"]
    assert set(target["depends_on"]) == {
        "aws_sqs_queue_policy.feed",
        "aws_sqs_queue_policy.dead",
    }


KEY_ID = "d0fca2a7-154d-435f-b81c-80e0dc870f05"
KEY_ARN = f"arn:aws:kms:{REGION}:{ACCOUNT}:key/{KEY_ID}"
ACL_ARN = f"arn:aws:wafv2:{GLOBAL_HOME}:{ACCOUNT}:global/webacl/test-acl/{KEY_ID}"


def key_event(operation="DisableKey"):
    event = raw(operation, "kms")
    event["requestParameters"] = {"keyId": KEY_ID}
    event["responseElements"] = {"keyId": KEY_ARN}
    return event


@pytest.mark.parametrize("name", ["EnableKey", "DisableKey"])
def test_kms_scoped_target(name):
    event = key_event(name)
    assert classify(event, ACCOUNT, REGION, NOW)["targets"] == [KEY_ARN]
    for key in [KEY_ID, KEY_ARN]:
        event["requestParameters"] = {"keyId": key}
        assert classify(event, ACCOUNT, REGION, NOW)["decision"] == "check"
    mrk = "mrk-" + "b" * 32
    event["requestParameters"] = {"keyId": mrk}
    event["responseElements"] = {"keyId": KEY_ARN.replace(KEY_ID, mrk)}
    assert classify(event, ACCOUNT, REGION, NOW)["targets"] == [
        event["responseElements"]["keyId"]
    ]


@pytest.mark.parametrize(
    "value",
    [
        "alias/test",
        "invalid",
        "",
        None,
        "mrk-" + "1" * 32,
        KEY_ARN.replace(ACCOUNT, "000000000000"),
        KEY_ARN.replace(REGION, GLOBAL_HOME),
    ],
)
def test_kms_mismatches_do_not_qualify(value):
    event = key_event()
    event["requestParameters"]["keyId"] = value
    assert classify(event, ACCOUNT, REGION, NOW)["decision"] == "rescan"
    event = key_event()
    event["responseElements"]["keyId"] = value
    assert classify(event, ACCOUNT, REGION, NOW)["decision"] == "rescan"
    assert (
        classify({**event, "errorCode": "AccessDenied"}, ACCOUNT, REGION, NOW)[
            "decision"
        ]
        == "denied"
    )


def acl_event():
    event = raw("UpdateWebACL", "wafv2", GLOBAL_HOME)
    event["requestParameters"] = {
        "name": "test-acl",
        "id": KEY_ID,
        "scope": "CLOUDFRONT",
    }
    event["responseElements"] = None
    return event


def test_waf_global_requires_exact_acl():
    data = acl_event()
    assert classify(data, ACCOUNT, GLOBAL_HOME, NOW)["targets"] == [ACL_ARN]
    for attrs in [{"id": "bad"}, {"name": "test/other"}, {"id": None}, {"name": None}]:
        event = acl_event()
        event["requestParameters"].update(attrs)
        assert classify(event, ACCOUNT, GLOBAL_HOME, NOW)["decision"] == "rescan"
    data["requestParameters"]["scope"] = "REGIONAL"
    with pytest.raises(ValueError):
        classify(data, ACCOUNT, GLOBAL_HOME, NOW)


@pytest.mark.django_db
@pytest.mark.parametrize("name", ["EnableKey", "DisableKey", "UpdateWebACL"])
def test_scoped_completion_requires_observation(
    provider_factory, tenants_fixture, name
):
    from api.db_utils import rls_transaction
    from api.models import RealtimeReceipt
    from api.realtime import service

    c = connection_for(provider_factory, tenants_fixture[0])
    if name == "UpdateWebACL":
        data = acl_event()
        result = {
            "ARN": ACL_ARN,
            "Name": "test-acl",
            "Id": KEY_ID,
            "Rules": [{"Name": "test"}],
        }
        target = ACL_ARN
        invalid = [
            {"ARN": ACL_ARN.replace("global", "regional")},
            {"Id": str(uuid4())},
            {"Name": "other"},
            {"Rules": None},
            {"Rules": [{}]},
            {"Rules": []},
        ]
        verdict = "PASS"
    else:
        data = key_event(name)
        enabled = name == "EnableKey"
        target = KEY_ARN
        result = {
            "Arn": target,
            "AWSAccountId": ACCOUNT,
            "KeyId": KEY_ID,
            "KeyManager": "CUSTOMER",
            "KeyState": "Enabled" if enabled else "Disabled",
            "Enabled": enabled,
        }
        invalid = [
            {"Arn": target.replace(REGION, GLOBAL_HOME)},
            {"AWSAccountId": "000000000000"},
            {"KeyManager": "AWS"},
            {"KeyId": str(uuid4())},
            {"KeyState": "PendingDeletion"},
            {"Enabled": not enabled},
            {"Enabled": int(enabled)},
        ]
        verdict = "PASS" if enabled else "FAIL"
    region = data["awsRegion"]
    event = service.receive(c, region, "queue", pack(data), NOW)
    assert event.decision == "check" and event.targets == [target]
    args = {
        "operation": name,
        "region": region,
        "targets": [target],
        "check": OPERATIONS[name]["check"],
        "version": OPERATIONS[name]["version"],
        "outcome": verdict,
        "now": NOW,
    }
    with pytest.raises(ValueError):
        service.complete(c, event.pk, **args)
    for delta in invalid:
        with pytest.raises(ValueError):
            service.complete(c, event.pk, observation={**result, **delta}, **args)
    assert service.complete(c, event.pk, observation=result, **args)
    assert not service.complete(c, event.pk, observation=result, **args)
    with rls_transaction(str(c.tenant_id)):
        proof = RealtimeReceipt.objects.get(pk=event.pk).outcome
        assert proof["outcome"] == verdict
        assert "KeyManager" not in proof and "Rules" not in proof
        table = service.report(c, NOW)
    row = next(row for row in table["regions"] if row["region"] == region)
    assert name not in {item["operation"] for item in row["missing"]}


@pytest.mark.parametrize(
    "name,source,answer",
    [
        (
            "AssumeRole",
            "sts",
            {
                "assumedRoleUser": {
                    "arn": f"arn:aws:sts::{ACCOUNT}:assumed-role/reader/pilot"
                }
            },
        ),
        (
            "GetFederationToken",
            "sts",
            {"federatedUser": {"arn": f"arn:aws:sts::{ACCOUNT}:federated-user/pilot"}},
        ),
        ("ConsoleLogin", "signin", {"ConsoleLogin": "Success"}),
    ],
)
def test_only_successful_activity_is_eligible(name, source, answer):
    event = raw(name, source)
    for result in (
        None,
        {},
        {"unrelated": "Success"},
        json.loads(
            json.dumps(answer)
            .replace(ACCOUNT, "000000000000")
            .replace("Success", "Unknown")
        ),
    ):
        assert (
            classify({**event, "responseElements": result}, ACCOUNT, REGION, NOW)[
                "decision"
            ]
            == "rescan"
        )
    event["responseElements"] = answer
    assert classify(event, ACCOUNT, REGION, NOW)["decision"] == "activity"
    assert (
        classify({**event, "errorCode": "Denied"}, ACCOUNT, REGION, NOW)["decision"]
        == "denied"
    )


@pytest.mark.django_db
def test_quarantine_explains_mismatch_without_payload(
    provider_factory, tenants_fixture
):
    from api.db_utils import rls_transaction
    from api.models import RealtimeAttempt, RealtimeReceipt
    from api.realtime import service

    c = connection_for(provider_factory, tenants_fixture[0])
    base = json.loads(pack(raw("AssumeRole", "sts")))
    for field, bad, expected_code in [
        ("recipientAccountId", "000000000000", "detail_account"),
        ("awsRegion", GLOBAL_HOME, "detail_region"),
        ("eventID", "not-for-logs", "schema"),
    ]:
        mismatch = json.dumps({**base, "detail": {**base["detail"], field: bad}})
        assert service.receive(c, REGION, "queue", mismatch, NOW) is None
        with rls_transaction(str(c.tenant_id)):
            assert (
                RealtimeAttempt.objects.filter(
                    connection=c, diagnostic=expected_code, status="quarantined"
                ).count()
                == 1
            )
    with rls_transaction(str(c.tenant_id)):
        assert not RealtimeReceipt.objects.filter(connection=c).exists()
        c.refresh_from_db()
    assert c.feeds[REGION]["gap"]


@pytest.mark.parametrize(
    "bad",
    [
        "ConsoleLogin",
        {"ConsoleLogin": False},
        ["ConsoleLogin", "Typo"],
        ["ConsoleLogin", None],
    ],
)
def test_activity_policy_requires_an_explicit_list_of_known_operations(bad):
    rows = matrix(inv(), {}, [], NOW, binding="test", policy={"activity": bad})[
        "regions"
    ]
    for row in rows:
        assert {
            "operation": "ConsoleLogin",
            "reason": "Activity approval required",
        } in row["missing"]


def test_overlapping_failures_cannot_shrink_recovery_gap():
    first = {"through": NOW - 4200, "gap": [NOW - 5200, NOW - 4800]}
    cursor = recover(
        first, NOW, 1, lambda *a: {"Events": [1]}, lambda r: False, lambda c: None
    )
    assert cursor["gap"] == [NOW - 5200, cursor["through"]]
    second = recover(
        cursor,
        NOW + 3600,
        1,
        lambda *a: {"Events": [2]},
        lambda r: False,
        lambda c: None,
    )
    assert second["gap"] == [NOW - 5200, second["through"]]


@pytest.mark.django_db
def test_quarantine_preserves_unresolved_intervals(provider_factory, tenants_fixture):
    from api.db_utils import rls_transaction
    from api.realtime import service

    c = connection_for(provider_factory, tenants_fixture[0])
    service.feed_status(c, REGION, NOW, {"gap": [NOW - 4000, NOW - 700]})
    assert service.receive(c, REGION, "queue", "bad", NOW) is None
    assert service.receive(
        c, REGION, "queue", pack(raw() | {"responseElements": None}), NOW + 3
    )
    service.repair(c, REGION, NOW + 10, lambda *a: {"Events": [{}]}, 1)
    with rls_transaction(str(c.tenant_id)):
        c.refresh_from_db()
    assert c.feeds[REGION]["gap"] == [NOW - 4000, NOW + 10]


def test_current_register_keeps_every_operation_and_requires_new_proof():
    from collections import Counter

    from api.realtime.coverage import epoch

    regions = [GLOBAL_HOME, REGION] + [f"ap-example-{n}" for n in range(1, 16)]
    inventory = inv(regions, now=NOW - 60)
    counts = Counter(
        OPERATIONS[name]["decision"] for r in regions for name in expected(r)
    )
    assert counts == {"activity": 51, "check": 564}
    assert len(OPERATIONS) == 55
    proof = {
        "epoch": epoch(inventory, "bound", {}),
        "operation": "EnableKey",
        "region": REGION,
        "occurred": NOW - 1,
        "via_queue": True,
        "attributed": True,
        "decision": "check",
        "targets": [KEY_ARN],
        "checked_targets": [KEY_ARN],
        "checked_at": NOW,
        "check": OPERATIONS["EnableKey"]["check"],
        "version": "2",
        "outcome": "PASS",
    }
    for change in (
        {"version": "1"},
        {"via_queue": False},
        {"epoch": "obsolete"},
        {"attributed": False},
        {"checked_targets": []},
        {"checked_at": NOW - 90},
    ):
        report = matrix(inventory, {}, [{**proof, **change}], NOW, binding="bound")
        assert sum(len(r["missing"]) for r in report["regions"]) == 615


def test_scoped_waf_empty_rules_can_only_support_failure():
    from api.realtime.scoped import verify_observation

    obs = {"ARN": ACL_ARN, "Id": KEY_ID, "Name": "test-acl", "Rules": []}
    verify_observation("UpdateWebACL", ACCOUNT, GLOBAL_HOME, [ACL_ARN], obs, "FAIL")
    with pytest.raises(ValueError):
        verify_observation("UpdateWebACL", ACCOUNT, GLOBAL_HOME, [ACL_ARN], obs, "PASS")


@pytest.mark.parametrize("name", ["", "shared/name", "x" * 129, None])
def test_inline_policy_target_requires_role_and_policy(name):
    event = raw("PutRolePolicy", "iam", GLOBAL_HOME)
    for params in [
        {"roleName": name, "policyName": "pilot"},
        {"roleName": "pilot", "policyName": name},
    ]:
        assert (
            classify({**event, "requestParameters": params}, ACCOUNT, GLOBAL_HOME, NOW)[
                "decision"
            ]
            == "rescan"
        )


@pytest.mark.parametrize("action,expected", [("s3:ListBucket", "PASS"), ("*", "FAIL")])
def test_inline_policy_binding_and_result(action, expected):
    from api.realtime.scoped import verify_observation

    data = raw("PutRolePolicy", "iam", GLOBAL_HOME)
    data["requestParameters"] = {"roleName": "pilot+role", "policyName": "pilot-policy"}
    data["responseElements"] = None
    event = classify(data, ACCOUNT, GLOBAL_HOME, NOW)
    targets = [f"{ACCOUNT}/role/pilot+role/policy/pilot-policy"]
    assert event["targets"] == targets and event["decision"] == "check"
    assert (
        OPERATIONS["PutRolePolicy"]["check"]
        == "iam_inline_policy_no_administrative_privileges"
    )
    obs = {
        "Account": ACCOUNT,
        "RoleName": "pilot+role",
        "PolicyName": "pilot-policy",
        "PolicyDocument": {
            "Statement": [{"Effect": "Allow", "Action": action, "Resource": "*"}]
        },
    }
    verify_observation("PutRolePolicy", ACCOUNT, GLOBAL_HOME, targets, obs, expected)
    for diff in [
        {"Account": "000000000000"},
        {"RoleName": "other"},
        {"PolicyName": "other"},
        {"PolicyDocument": {}},
        {"PolicyDocument": {"Statement": [{}]}},
        {"PolicyDocument": {"Statement": "malformed"}},
    ]:
        with pytest.raises(ValueError):
            verify_observation(
                "PutRolePolicy",
                ACCOUNT,
                GLOBAL_HOME,
                targets,
                {**obs, **diff},
                expected,
            )
    with pytest.raises(ValueError):
        verify_observation(
            "PutRolePolicy",
            ACCOUNT,
            GLOBAL_HOME,
            targets,
            obs,
            "PASS" if expected == "FAIL" else "FAIL",
        )


@pytest.mark.django_db
def test_inline_document_is_verified_without_persisting_policy(
    provider_factory, tenants_fixture
):
    from api.db_utils import rls_transaction
    from api.models import RealtimeReceipt
    from api.realtime import service

    c = connection_for(provider_factory, tenants_fixture[0])
    data = raw("PutRolePolicy", "iam", GLOBAL_HOME)
    data["requestParameters"] = {"roleName": "pilot", "policyName": "first"}
    event = service.receive(c, GLOBAL_HOME, "queue", pack(data), NOW)
    spec = OPERATIONS["PutRolePolicy"]
    args = {
        "operation": event.operation,
        "region": GLOBAL_HOME,
        "targets": event.targets,
        "check": spec["check"],
        "version": spec["version"],
        "outcome": "PASS",
        "now": NOW,
    }
    obs = {
        "Account": ACCOUNT,
        "RoleName": "pilot",
        "PolicyName": "first",
        "PolicyDocument": {
            "Statement": {"Effect": "Deny", "Action": "s3:GetObject", "Resource": "*"}
        },
    }
    with pytest.raises(ValueError):
        service.complete(
            c, event.pk, **args, observation={**obs, "PolicyName": "other"}
        )
    assert service.complete(c, event.pk, **args, observation=obs)
    with rls_transaction(str(c.tenant_id)):
        proof = RealtimeReceipt.objects.get(pk=event.pk)
        assert proof.completed and proof.outcome["outcome"] == "PASS"
        assert (
            "PolicyDocument" not in proof.outcome
            and "s3:GetObject" not in json.dumps(proof.outcome)
        )
