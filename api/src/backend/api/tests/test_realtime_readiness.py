"""A quiet account still needs a verified queue route in every enabled region."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from api.db_utils import rls_transaction
from api.realtime import catalog, coverage, service
from api.tests.test_realtime import (
    ACCOUNT,
    GLOBAL_HOME,
    NOW,
    REGION,
    connection_for,
    history,
    inv,
    pack,
    raw,
)

ACTIVITY = ["AssumeRole", "GetFederationToken", "ConsoleLogin"]
POLICY = {"mode": "monitor", "activity": ACTIVITY}
ROLE = f"arn:aws:sts::{ACCOUNT}:assumed-role/BoundReader/ostya-test"


def signal(region, request_id, when=NOW):
    event = raw("AssumeRole", "sts", region)
    event.update(
        requestID=request_id,
        eventTime=datetime.fromtimestamp(when, UTC).isoformat(),
        responseElements={"assumedRoleUser": {"arn": ROLE}},
    )
    return event


def route(c, region):
    service.feed_status(c, region, NOW, {"healthy": True, "observed": NOW})
    key = str(uuid4())
    service.expect_probe(c, region, key, ROLE, NOW)
    return signal(region, key)


def test_quiet_account_needs_transport_and_qualification():
    scope = inv(now=NOW - 3600)
    generation = coverage.epoch(scope, "one", POLICY)
    feeds = {
        r: {"epoch": generation, "healthy": True, "observed": NOW, "probe_at": NOW - 4}
        for r in scope["regions"]
    }

    def gate():
        return coverage.matrix(scope, feeds, [], NOW, binding="one", policy=POLICY)

    assert gate()["state"] == "Ready"
    assert gate()["qualification"]["qualified"] == len(catalog.expected(REGION)) + len(
        catalog.expected(GLOBAL_HOME)
    )
    for delta in [
        {"healthy": False},
        {"observed": NOW - 900},
        {"probe_at": NOW - 900},
        {"probe_at": NOW + 1},
        {"gap": [NOW - 10, NOW]},
        {"recovering": True},
        {"epoch": "another"},
    ]:
        saved = feeds[GLOBAL_HOME]
        feeds[GLOBAL_HOME] = {**saved, **delta}
        report = gate()
        assert report["state"] == "Degraded"
        assert all(item["feed"] is False for item in report["globals"])
        assert not any(item["missing"] for item in report["regions"])
        feeds[GLOBAL_HOME] = saved
        assert gate()["state"] == "Ready"


@pytest.mark.django_db
def test_readiness_probe_must_match_bound_request_and_queue(
    tenants_fixture, provider_factory
):
    c = connection_for(provider_factory, tenants_fixture[0])
    with rls_transaction(str(c.tenant_id)):
        c.policy = POLICY
        c.save()
    a, b = (route(c, reg) for reg in [REGION, GLOBAL_HOME])

    def status(when=NOW):
        with rls_transaction(str(c.tenant_id)):
            c.refresh_from_db()
            return service.report(c, when)["state"]

    service.receive(c, REGION, "queue", pack(a), NOW)
    service.receive(c, GLOBAL_HOME, "lookup", history(b), NOW)
    assert status() == "Degraded"
    for invalid in [
        signal(GLOBAL_HOME, a["requestID"]),
        signal(GLOBAL_HOME, str(uuid4())),
        signal(GLOBAL_HOME, b["requestID"], NOW - 1800),
        dict(
            signal(GLOBAL_HOME, b["requestID"]),
            responseElements={"assumedRoleUser": {"arn": ROLE + "unexpected"}},
        ),
    ]:
        service.receive(c, GLOBAL_HOME, "queue", pack(invalid), NOW)
        assert status() == "Degraded"
    service.receive(c, GLOBAL_HOME, "queue", pack(b), NOW)
    assert status() == "Ready"
    for reg, event in [(REGION, a), (GLOBAL_HOME, b)]:
        service.feed_status(c, reg, NOW + 899, {"healthy": True, "observed": NOW + 899})
        service.receive(c, reg, "queue", pack(event), NOW + 899)
    assert status(NOW + 900) == "Degraded"
    for reg in [REGION, GLOBAL_HOME]:
        key = str(uuid4())
        service.expect_probe(c, reg, key, ROLE, NOW + 901)
        service.receive(c, reg, "queue", pack(signal(reg, key, NOW + 901)), NOW + 901)
    assert status(NOW + 901) == "Ready"


def test_trail_must_cover_management_and_global_events():
    from unittest.mock import Mock

    from api.realtime.collector import verified_trail

    monitor = Mock()
    client = monitor.client.return_value
    arn = f"arn:aws:cloudtrail:{GLOBAL_HOME}:{ACCOUNT}:trail/unit"
    trail = {
        "HomeRegion": GLOBAL_HOME,
        "TrailARN": arn,
        "IncludeGlobalServiceEvents": True,
        "IsMultiRegionTrail": True,
    }
    client.describe_trails.return_value = {"trailList": [trail]}
    selector = {"IncludeManagementEvents": True, "ReadWriteType": "All"}
    client.get_event_selectors.return_value = {
        "TrailARN": arn,
        "EventSelectors": [selector],
    }
    client.get_trail_status.return_value = {"IsLogging": True}
    assert verified_trail(monitor, ACCOUNT, REGION, {})
    for change in (
        {"IncludeManagementEvents": False},
        {"ReadWriteType": "WriteOnly"},
        {"ReadWriteType": "ReadOnly"},
        {"ExcludeManagementEventSources": ["kms.amazonaws.com"]},
    ):
        client.get_event_selectors.return_value = {
            "TrailARN": arn,
            "EventSelectors": [{**selector, **change}],
        }
        assert not verified_trail(monitor, ACCOUNT, REGION, {})
    client.get_event_selectors.return_value = {
        "TrailARN": arn,
        "EventSelectors": [selector],
    }
    for delta in (
        {"IsMultiRegionTrail": False},
        {"IncludeGlobalServiceEvents": False},
        {"TrailARN": arn.replace(ACCOUNT, "000000000000")},
    ):
        client.describe_trails.return_value = {"trailList": [{**trail, **delta}]}
        assert not verified_trail(monitor, ACCOUNT, REGION, {})
    client.describe_trails.return_value = {"trailList": [trail]}
    client.get_trail_status.return_value = {"IsLogging": False}
    assert not verified_trail(monitor, ACCOUNT, REGION, {})


def test_corrupted_or_superseded_release_is_never_accepted(monkeypatch, tmp_path):
    import json
    from copy import deepcopy

    from api.realtime import qualification

    approved = json.loads(qualification.EVIDENCE.read_text())
    assert len(qualification.validate(approved)) == 615
    for change in (
        "digest",
        "implementation",
        "register",
        "missing",
        "version",
        "outcome",
        "duplicate",
        "unknown",
        "wrong_class",
    ):
        candidate = deepcopy(approved)
        rows = candidate["results"]
        if change in ("register", "implementation"):
            candidate[change] = "superseded"
        elif change == "missing":
            rows.pop()
        elif change == "duplicate":
            rows[-1] = rows[0]
        elif change == "unknown":
            rows[0][1] = "NotRegistered"
        elif change == "version":
            rows[0][2] = "obsolete"
        elif change == "outcome":
            rows[0][3] = "UNKNOWN"
        elif change == "wrong_class":
            rows[0][3] = "PASS" if rows[0][3] == "ACTIVITY" else "ACTIVITY"
        candidate.pop("digest")
        candidate["digest"] = (
            "altered" if change == "digest" else qualification.digest(candidate)
        )
        with pytest.raises(ValueError):
            qualification.validate(candidate)
    with monkeypatch.context() as patch:
        path = tmp_path / "corrupt.json"
        patch.setattr(qualification, "EVIDENCE", path)
        for value in (None, "{", "[]"):
            if value is not None:
                path.write_text(value)
            qualification.release.cache_clear()
            assert qualification.release() == (frozenset(), None)
    qualification.release.cache_clear()


def test_expansion_requires_a_new_qualification_and_probe():
    policy = {"activity": ACTIVITY}
    previous = inv(now=NOW - 60)
    expanded = inv([REGION, GLOBAL_HOME, "ap-example-1"], previous, NOW - 30)
    g = coverage.epoch(expanded, "one", policy)
    feeds = {
        r: {"healthy": True, "observed": NOW, "epoch": g, "probe_at": NOW}
        for r in expanded["regions"]
    }
    report = coverage.matrix(expanded, feeds, [], NOW, binding="one", policy=policy)
    assert report["state"] == "Degraded"
    extra = next(row for row in report["regions"] if row["region"] == "ap-example-1")
    assert len(extra["missing"]) == extra["required"]
    assert {item["reason"] for item in extra["missing"]} == {
        "Release qualification missing"
    }


def test_qualification_cannot_stand_in_for_policy_approval():
    scope = inv(now=NOW - 1)
    feeds = {
        r: {
            "healthy": True,
            "observed": NOW,
            "probe_at": NOW,
            "epoch": coverage.epoch(scope, "one", {}),
        }
        for r in scope["regions"]
    }
    report = coverage.matrix(scope, feeds, [], NOW, binding="one")
    assert report["state"] == "Degraded"
    assert all(row["feed"] and len(row["missing"]) == 3 for row in report["regions"])
    assert report["qualification"]["required"] == report["qualification"]["qualified"]


@pytest.mark.django_db
def test_invalidated_route_needs_new_traffic(tenants_fixture, provider_factory):
    c = connection_for(provider_factory, tenants_fixture[0])
    event = route(c, REGION)
    service.receive(c, REGION, "queue", pack(event), NOW)
    with pytest.raises(ValueError, match="probe_requires_queue"):
        service.feed_status(c, REGION, NOW, {"probe_at": NOW})
    service.feed_status(c, REGION, NOW, {"healthy": False})
    service.feed_status(c, REGION, NOW + 1, {"healthy": True, "observed": NOW + 1})
    service.receive(c, REGION, "queue", pack(event), NOW + 1)
    with rls_transaction(str(c.tenant_id)):
        c.refresh_from_db()
        assert "probe_at" not in c.feeds[REGION]
        assert "pending" not in c.feeds[REGION]


@pytest.mark.django_db(transaction=True)
def test_poll_registers_the_verified_reader_request(
    tenants_fixture, provider_factory, monkeypatch
):
    import json
    from types import SimpleNamespace
    from unittest.mock import Mock

    from api.realtime import collector
    from api.realtime.contracts import STATE, pattern, policy, trust

    c = connection_for(provider_factory, tenants_fixture[0])
    role = {"id": "AROAEXAMPLE", "arn": f"arn:aws:iam::{ACCOUNT}:role/BoundReader"}
    spec = {
        "principal": f"arn:aws:iam::{ACCOUNT}:role/Operator",
        "external_id": "x" * 35,
        "monitor": {"arn": "monitor"},
        "account": ACCOUNT,
        "binding": str(c.binding),
        "readers": {REGION: role},
    }
    reader = Mock()
    monitor = Mock()
    api = monitor.client.return_value
    api.get_role.return_value = {
        "Role": {
            "RoleId": role["id"],
            "Arn": role["arn"],
            "AssumeRolePolicyDocument": trust(spec["principal"], spec["external_id"]),
        }
    }
    name = f"ostya-{c.binding}-events"
    queue = f"arn:aws:sqs:{REGION}:{ACCOUNT}:{name}"
    dead = queue[:-6] + "dead"
    rule = f"arn:aws:events:{REGION}:{ACCOUNT}:rule/{name}"
    api.describe_rule.return_value = {
        "Arn": rule,
        "State": STATE,
        "EventPattern": json.dumps(pattern()),
    }
    api.list_targets_by_rule.return_value = {
        "Targets": [{"Arn": queue, "DeadLetterConfig": {"Arn": dead}}]
    }
    session = f"ostya-{c.binding}"
    arn = f"arn:aws:sts::{ACCOUNT}:assumed-role/BoundReader/{session}"
    client = reader.client.return_value
    client.get_caller_identity.return_value = {
        "Account": ACCOUNT,
        "Arn": arn,
        "UserId": role["id"] + ":" + session,
    }
    client.get_queue_attributes.return_value = {
        "Attributes": {
            "RedrivePolicy": json.dumps(
                {"deadLetterTargetArn": dead, "maxReceiveCount": 5}
            ),
            "QueueArn": queue,
            "SqsManagedSseEnabled": "true",
            "Policy": json.dumps(policy(queue, rule, ACCOUNT, role["arn"])),
        }
    }
    request_id = str(uuid4())
    sts = Mock()
    sts.assume_role.return_value = {
        "Credentials": {
            "AccessKeyId": "test",
            "SecretAccessKey": "test",
            "SessionToken": "test",
        },
        "ResponseMetadata": {"RequestId": request_id},
    }
    sdk = Mock()
    sdk.client.return_value = sts
    sdk.Session.return_value = reader
    monkeypatch.setattr(collector, "boto3", sdk)
    monkeypatch.setattr(collector, "time", SimpleNamespace(time=lambda: NOW))
    event = signal(REGION, request_id)
    event["responseElements"]["assumedRoleUser"]["arn"] = arn
    client.receive_message.return_value = {
        "Messages": [{"Body": pack(event), "ReceiptHandle": "one"}]
    }
    collector.poll(c, spec, REGION, monitor)
    assert (
        sdk.client.call_args.kwargs["endpoint_url"]
        == f"https://sts.{REGION}.amazonaws.com"
    )
    client.delete_message.assert_called_once()
    with rls_transaction(str(c.tenant_id)):
        c.refresh_from_db()
        assert c.feeds[REGION]["probe_at"] == NOW
        assert not c.feeds[REGION]["pending"]
        assert request_id not in json.dumps(c.feeds)
