import json

import pytest
from api.realtime import catalog, service
from api.realtime.global_checks import assess
from api.tests.test_realtime import (
    ACCOUNT,
    GLOBAL_HOME,
    NOW,
    REGION,
    connection_for,
    pack,
    raw,
)


def test_cross_account_is_separate_not_prior_activity():
    d = raw("AssumeRole", "sts")
    d["userIdentity"] = {"accountId": ACCOUNT}
    d["requestParameters"] = {"roleArn": "arn:aws:iam::000000000000:role/review"}
    d["responseElements"] = {
        "assumedRoleUser": {
            "arn": "arn:aws:sts::000000000000:assumed-role/review/session"
        }
    }
    assert catalog.classify(d, ACCOUNT, REGION, NOW)["decision"] == "external"
    d["requestParameters"]["roleArn"] = "arn:aws:iam::000000000000:role/other"
    assert catalog.classify(d, ACCOUNT, REGION, NOW)["decision"] == "rescan"


def test_global_sts_transport_requires_service_attribution():
    d = raw("AssumeRole", "sts")
    d["responseElements"] = {
        "assumedRoleUser": {
            "arn": f"arn:aws:sts::{ACCOUNT}:assumed-role/review/session"
        }
    }
    e = json.loads(pack(d))
    e["region"] = GLOBAL_HOME
    with pytest.raises(ValueError, match="detail_region"):
        catalog.envelope(json.dumps(e), ACCOUNT, GLOBAL_HOME, NOW)
    d["additionalEventData"] = {
        "RequestDetails": {"endpointType": "global", "awsServingRegion": REGION}
    }
    e["detail"] = d
    assert (
        catalog.envelope(json.dumps(e), ACCOUNT, GLOBAL_HOME, NOW)["decision"]
        == "transit"
    )
    d["additionalEventData"]["RequestDetails"]["awsServingRegion"] = "us-west-1"
    with pytest.raises(ValueError, match="detail_region"):
        catalog.envelope(json.dumps(e), ACCOUNT, GLOBAL_HOME, NOW)


@pytest.mark.parametrize(
    "op",
    "CreateRole DeleteRole DeleteRolePolicy CreatePolicy AttachPolicy DetachPolicy UpdatePolicy ChangeResourceRecordSets".split(),
)
def test_invalid_global_request(op):
    e = raw(op, catalog.OPERATIONS[op]["service"], GLOBAL_HOME)
    assert catalog.classify(e, ACCOUNT, GLOBAL_HOME, NOW)["decision"] == "rescan"
    with pytest.raises(ValueError):
        assess(op, ACCOUNT, "anything", {})


@pytest.mark.django_db
def test_gap_requires_matching_fresh_rescan(provider_factory, tenants_fixture):
    from api.db_utils import rls_transaction

    c = connection_for(provider_factory, tenants_fixture[0])
    service.feed_status(c, REGION, NOW, {"gap": [NOW - 4, NOW]})
    with rls_transaction(str(c.tenant_id)):
        c.refresh_from_db()
    with pytest.raises(ValueError):
        service.resolve_gap(c, REGION, [NOW - 4, NOW - 1], NOW + 4, [])
    with pytest.raises(ValueError):
        service.resolve_gap(c, REGION, [NOW - 4, NOW], NOW + 4, [])


@pytest.mark.django_db
def test_exact_scope_and_epoch_recover_gap_without_queue_credit(
    provider_factory, tenants_fixture
):
    from api.db_utils import rls_transaction

    c = connection_for(provider_factory, tenants_fixture[0])
    gap = [NOW - 50, NOW - 20]
    service.feed_status(c, REGION, NOW, {"gap": gap, "healthy": True, "observed": NOW})
    rows = [
        {
            "epoch": service.generation(c),
            "account": ACCOUNT,
            "region": REGION,
            "scope": "region",
            "complete": True,
            "started": NOW - 10,
            "checked": NOW,
            "outcome": "PASS",
            "check": catalog.OPERATIONS[op]["check"],
            "version": catalog.OPERATIONS[op]["version"],
        }
        for op in catalog.expected(REGION)
        if catalog.OPERATIONS[op]["decision"] == "check"
    ]
    for invalid in (
        {"account": "wrong"},
        {"epoch": "old"},
        {"region": GLOBAL_HOME},
        {"scope": "partial"},
        {"outcome": "DENIED"},
        {"complete": False},
        {"started": NOW - 21},
    ):
        with pytest.raises(ValueError):
            service.resolve_gap(
                c, REGION, gap, NOW, [{**rows[0], **invalid}, *rows[1:]]
            )
    with pytest.raises(ValueError):
        service.resolve_gap(c, REGION, gap, NOW, rows[:1])
    service.resolve_gap(c, REGION, gap, NOW, rows)
    with rls_transaction(str(c.tenant_id)):
        c.refresh_from_db()
        assert not c.feeds[REGION].get("gap")
        assert all(
            not r["feed"] and "Queue delivery probe missing or expired" in r["reasons"]
            for r in service.report(c, NOW)["regions"]
        )


def examples():
    rid = "AROA1234567890ABCDEF"
    role = {"roleName": "demo"}
    policy = "p-example01"
    name = "policy"
    doc = {"Statement": [{"Effect": "Deny", "Action": "*", "Resource": "*"}]}
    arn = f"arn:aws:iam::{ACCOUNT}:policy/{name}"
    yield (
        "CreateRole",
        role,
        {"role": {**role, "roleId": rid, "arn": f"arn:aws:iam::{ACCOUNT}:role/demo"}},
        {
            "id": rid,
            "role": "demo",
            "trust": {"Statement": [{"Effect": "Allow", "Principal": "*"}]},
        },
        "FAIL",
    )
    yield (
        "CreatePolicy",
        {"policyName": name},
        {"policy": {"policyName": name, "arn": arn}},
        {"arn": arn, "version": "v1", "document": doc},
        "PASS",
    )
    for op in ("DeleteRole", "DeleteRolePolicy"):
        yield (
            op,
            {**role, "policyName": "demo"},
            {},
            {"prior_id": rid, "confirmed_absent": True, "same_identity": True},
            "PASS",
        )
    for op in ("AttachPolicy", "DetachPolicy"):
        yield (
            op,
            {"policyId": policy, "targetId": ACCOUNT},
            {},
            {
                "type": "SERVICE_CONTROL_POLICY",
                "policy": policy,
                "complete": True,
                "targets": [ACCOUNT] if op == "AttachPolicy" else [],
            },
            "PASS",
        )
    from api.realtime.global_checks import fingerprint

    yield (
        "UpdatePolicy",
        {"policyId": policy, "name": "current"},
        {"policy": {"policySummary": {"type": "SERVICE_CONTROL_POLICY", "id": policy}}},
        {
            "type": "SERVICE_CONTROL_POLICY",
            "policy": policy,
            "complete": True,
            "targets": [ACCOUNT],
            "change_hash": fingerprint({"name": "current"}),
        },
        "PASS",
    )
    yield (
        "ChangeResourceRecordSets",
        {
            "hostedZoneId": "Z123",
            "changeBatch": {
                "changes": [
                    {
                        "action": "UPSERT",
                        "resourceRecordSet": {"name": "a.example", "type": "A"},
                    }
                ]
            },
        },
        {"changeInfo": {"id": "/change/C123"}},
        {
            "key": ["a.example.", "A", ""],
            "change": "C123",
            "status": "INSYNC",
            "zone": "Z123",
            "complete": True,
            "present": True,
        },
        "PASS",
    )


@pytest.mark.parametrize(
    "op,request_data,response,observation,expected", list(examples())
)
def test_global_scoped_checks(op, request_data, response, observation, expected):
    data = raw(op, catalog.OPERATIONS[op]["service"], GLOBAL_HOME)
    data.update(
        requestParameters=request_data,
        responseElements=response,
        requestID="1234567890123",
    )
    event = catalog.classify(data, ACCOUNT, GLOBAL_HOME, NOW)
    assert event["decision"] == "check"
    (target,) = event["targets"]
    proof = {
        **observation,
        "target": target,
        "account": ACCOUNT,
        "prior_target": target,
    }
    assert assess(op, ACCOUNT, target, proof) == expected
    for k in ("target", "account", *observation):
        with pytest.raises(ValueError):
            assess(
                op, ACCOUNT, target, {key: v for key, v in proof.items() if key != k}
            )
