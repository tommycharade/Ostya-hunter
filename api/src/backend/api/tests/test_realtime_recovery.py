"""Regional delivery and scoped recovery under real collector contracts."""

import json
from unittest.mock import Mock

import pytest
from api.realtime import catalog, collector
from api.tests.test_realtime import ACCOUNT, GLOBAL_HOME, NOW, REGION, pack, raw

pytestmark = pytest.mark.django_db


def global_request():
    detail = raw("AssumeRole", "sts", "global")
    detail.update(
        tlsDetails={"clientProvidedHostHeader": "sts.amazonaws.com"},
        additionalEventData={
            "RequestDetails": {"endpointType": "global", "awsServingRegion": REGION}
        },
        responseElements={
            "assumedRoleUser": {
                "arn": f"arn:aws:sts::{ACCOUNT}:assumed-role/reader/session"
            }
        },
    )
    return {**json.loads(pack(detail)), "region": GLOBAL_HOME}


def test_global_marker_is_transport_only():
    payload = global_request()
    result = catalog.envelope(json.dumps(payload), ACCOUNT, GLOBAL_HOME, NOW)
    assert result["decision"] == "transit"


@pytest.mark.parametrize(
    "corrupt",
    [
        {"awsRegion": "us-west-1"},
        {"recipientAccountId": "000000000000"},
        {"tlsDetails": {"clientProvidedHostHeader": "sts.eu-west-2.amazonaws.com"}},
        {"eventSource": "iam.amazonaws.com"},
        {"responseElements": {}},
        {"additionalEventData": {}},
        {
            "additionalEventData": {
                "RequestDetails": {
                    "endpointType": "global",
                    "awsServingRegion": "global",
                }
            }
        },
    ],
)
def test_misrouted_requests_still_rejected(corrupt):
    payload = global_request()
    payload["detail"].update(corrupt)
    with pytest.raises(ValueError):
        catalog.envelope(json.dumps(payload), ACCOUNT, GLOBAL_HOME, NOW)


def test_bounded_drain_handles_multiple_short_batches(monkeypatch):
    client = Mock()
    client.receive_message.side_effect = [
        {"Messages": [{"Body": "a", "ReceiptHandle": "one"}]},
        {"Messages": [{"Body": "b", "ReceiptHandle": "two"}]},
        {},
    ]
    accepted = []

    def receive(c, region, source, data, now, ack):
        assert client.delete_message.call_count == len(accepted)
        accepted.append(data)
        ack()

    monkeypatch.setattr(collector.service, "receive", receive)
    collector.drain_queue(None, REGION, client, "url")
    assert accepted == ["a", "b"]
    assert client.delete_message.call_count == 2


def test_scan_rejects_partial_or_repeated_pages():
    from api.realtime.rescan import pages

    method = Mock(return_value={"Items": [], "NextToken": "A"})
    with pytest.raises(ValueError):
        list(pages(method, "Items"))
    with pytest.raises(ValueError):
        list(pages(Mock(return_value={"IsTruncated": True}), "Items"))
    with pytest.raises(ValueError):
        list(pages(Mock(return_value={}), "Items"))


def test_inventory_requires_complete_consistent_controls():
    from types import SimpleNamespace

    from api.realtime.rescan import evidence

    c = SimpleNamespace(account=ACCOUNT)
    with pytest.raises(ValueError):
        evidence(c, GLOBAL_HOME, "a", NOW, NOW, {})
    with pytest.raises(ValueError):
        evidence(c, GLOBAL_HOME, "a", NOW, NOW, {"unknown": ["PASS"]})


def test_empty_scope_does_not_count_as_a_security_pass():
    from types import SimpleNamespace

    from api.realtime.rescan import evidence

    controls = {
        catalog.OPERATIONS[n]["check"]: []
        for n in catalog.expected(GLOBAL_HOME)
        if catalog.OPERATIONS[n]["decision"] == "check"
    }
    controls["ec2_ebs_default_encryption"] = ["FAIL"]
    rows = evidence(
        SimpleNamespace(account=ACCOUNT), GLOBAL_HOME, "gen", NOW, NOW, controls
    )
    assert len(rows) == 27
    assert sum(x["outcome"] == "EMPTY" for x in rows) == 26
    assert all(x["outcome"] != "PASS" for x in rows)
    controls["ec2_ebs_default_encryption"] = ["UNKNOWN"]
    with pytest.raises(ValueError):
        evidence(
            SimpleNamespace(account=ACCOUNT), GLOBAL_HOME, "gen", NOW, NOW, controls
        )


def test_rescan_rejects_other_tenant_and_unconfirmed_region(
    tenants_fixture, provider_factory
):
    from api.models import RealtimeConnection
    from api.realtime import rescan
    from api.tests.test_realtime import connection_for

    c = connection_for(provider_factory, tenants_fixture[0])
    with pytest.raises(RealtimeConnection.DoesNotExist):
        rescan.run(tenants_fixture[1].pk, c.binding, REGION)
    with pytest.raises(ValueError):
        rescan.run(c.tenant_id, c.binding, "us-west-1")


def test_empty_target_evidence_does_not_manufacture_a_probe(
    tenants_fixture, provider_factory
):
    from api.db_utils import rls_transaction
    from api.realtime import rescan, service
    from api.tests.test_realtime import connection_for

    c = connection_for(provider_factory, tenants_fixture[0])
    interval = [NOW - 700, NOW - 600]
    service.feed_status(
        c, REGION, NOW, {"observed": NOW, "healthy": True, "gap": interval}
    )
    checks = {
        catalog.OPERATIONS[n]["check"]: ["FAIL"]
        for n in catalog.expected(REGION)
        if catalog.OPERATIONS[n]["decision"] == "check"
    }
    checks["ec2_instance_public_ip"] = []
    rows = rescan.evidence(c, REGION, service.generation(c), NOW - 10, NOW, checks)
    with pytest.raises(ValueError):
        service.resolve_gap(
            c,
            REGION,
            interval,
            NOW,
            [{**r, "outcome": "EMPTY", "targets": 0, "failures": 0} for r in rows],
        )
    summary = service.resolve_gap(c, REGION, interval, NOW, rows)
    assert summary["results"]["ec2_instance_public_ip"]["outcome"] == "EMPTY"
    assert summary["results"]["ec2_ebs_default_encryption"]["outcome"] == "FAIL"
    with rls_transaction(str(c.tenant_id)):
        c.refresh_from_db()
        assert "gap" not in c.feeds[REGION]
        assert "probe_at" not in c.feeds[REGION]


def test_endpoint_region_never_receives_global_probe_credit(
    tenants_fixture, provider_factory
):
    from api.db_utils import rls_transaction
    from api.models import RealtimeAttempt, RealtimeReceipt
    from api.realtime import service
    from api.tests.test_realtime import connection_for

    c = connection_for(provider_factory, tenants_fixture[0])
    payload = global_request()
    payload["detail"]["requestID"] = "request"
    arn = payload["detail"]["responseElements"]["assumedRoleUser"]["arn"]
    service.expect_probe(c, GLOBAL_HOME, "request", arn, NOW - 3)
    service.receive(c, GLOBAL_HOME, "queue", json.dumps(payload), NOW)
    with rls_transaction(str(c.tenant_id)):
        c.refresh_from_db()
        assert not c.feeds[GLOBAL_HOME].get("probe_at")
        assert RealtimeAttempt.objects.get(connection=c).status == "transit"
        assert not RealtimeReceipt.objects.filter(connection=c).exists()


def test_dry_run_and_resolution_are_bound_to_current_gap(
    tenants_fixture, provider_factory, monkeypatch
):
    from types import SimpleNamespace

    from api.db_utils import rls_transaction
    from api.models import ProviderSecret
    from api.realtime import rescan, service
    from api.tests.test_realtime import connection_for

    c = connection_for(provider_factory, tenants_fixture[0])
    tenant = str(c.tenant_id)
    with rls_transaction(tenant):
        c.policy = {"mode": "observe", "entitled": True}
        c.save(update_fields=["policy"])
        secret = ProviderSecret(
            tenant_id=tenant, provider_id=c.provider_id, secret_type="role"
        )
        secret.secret = {"role_arn": "test"}
        secret.save()
    gap = [NOW - 500, NOW - 400]
    service.feed_status(
        c,
        REGION,
        NOW,
        {"gap": gap, "healthy": True, "observed": NOW, "error": "Quarantined event"},
    )
    monkeypatch.setattr(rescan, "time", SimpleNamespace(time=lambda: NOW))
    monkeypatch.setattr(rescan, "scan_session", Mock(return_value=Mock()))

    def snapshot(c, region, interval, started, session):
        controls = {
            catalog.OPERATIONS[n]["check"]: ["FAIL"]
            for n in catalog.expected(region)
            if catalog.OPERATIONS[n]["decision"] == "check"
        }
        return rescan.evidence(c, region, service.generation(c), started, NOW, controls)

    monkeypatch.setattr(rescan, "inspect_scope", snapshot)
    assert not rescan.run(tenant, c.binding, REGION)["resolved"]
    with rls_transaction(tenant):
        c.refresh_from_db()
        assert c.feeds[REGION]["gap"] == gap

    def moved(*args):
        service.feed_status(c, REGION, NOW, {"gap": [NOW - 250, NOW - 200]})
        return snapshot(*args)

    monkeypatch.setattr(rescan, "inspect_scope", moved)
    with pytest.raises(ValueError, match="stale_gap"):
        rescan.run(tenant, c.binding, REGION, resolve=True)
    monkeypatch.setattr(rescan, "inspect_scope", snapshot)
    result = rescan.run(tenant, c.binding, REGION, resolve=True)
    assert result["summary"]["interval"] == [NOW - 500, NOW - 200]
    assert result["summary"]["controls"] == 13
    with rls_transaction(tenant):
        c.refresh_from_db()
        assert c.feeds[REGION]["rescan"]["digest"] == result["summary"]["digest"]
        assert "probe_at" not in c.feeds[REGION]


def test_bound_reader_session_policy_only_permits_scoped_reads():
    from api.realtime.rescan import READS

    assert all(
        op.split(":")[1].startswith(("Describe", "Get", "List", "Lookup"))
        and "*" not in op
        for op in READS
    )
    assert not {"s3:GetObject", "kms:Decrypt", "secretsmanager:GetSecretValue"} & set(
        READS
    )


def test_queue_drain_is_bounded_and_never_acknowledges_a_failed_write(monkeypatch):
    client = Mock()
    client.receive_message.side_effect = [
        {"Messages": [{"Body": "a", "ReceiptHandle": str(i)}]} for i in range(15)
    ]

    def process(*args):
        args[-1]()

    monkeypatch.setattr(collector.service, "receive", process)
    collector.drain_queue(None, REGION, client, "url")
    assert client.receive_message.call_count == client.delete_message.call_count == 10
    monkeypatch.setattr(
        collector.service, "receive", Mock(side_effect=RuntimeError("rollback"))
    )
    with pytest.raises(RuntimeError):
        collector.drain_queue(None, REGION, client, "url")
    assert client.delete_message.call_count == 10
