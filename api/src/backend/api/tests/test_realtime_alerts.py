"""Synthetic monitor-only p1 substitute. Never sends mail or writes to AWS."""

from datetime import timedelta
from unittest.mock import Mock
from uuid import uuid4

import pytest
from api.db_utils import rls_transaction
from api.models import AlertNotice, AlertRule, MonitorIssue, MonitorObservation
from api.realtime import dispatch, journey, worker
from api.tests.realtime_register import capture_send, full_register
from api.tests.test_alerts import BASE, BOX, create, write
from api.tests.test_realtime import REGION, connection_for
from django.utils import timezone

pytestmark = pytest.mark.django_db
CHECK = "s3_bucket_level_public_access_block"


@pytest.fixture
def subscriptions(tenants_fixture, provider_factory, authenticated_client):
    c = connection_for(provider_factory, tenants_fixture[0])
    c.policy = {"mode": "monitor", "entitled": True}
    with rls_transaction(str(c.tenant_id)):
        c.save()
    create(authenticated_client, source="either", trigger="both")
    create(
        authenticated_client,
        source="either",
        trigger="after_scan",
        condition={
            "op": "count_gte",
            "value": 1,
            "filter": {"resource_uid": ["arn:aws:s3:::bucket-alpha"]},
        },
    )
    with rls_transaction(str(c.tenant_id)):
        AlertRule.objects.filter(tenant_id=c.tenant_id).update(
            policy_changed_at=timezone.now() - timedelta(days=3)
        )
    return c


@pytest.fixture
def monitor(subscriptions, monkeypatch):
    # Fast unit scenarios exercise individual state transitions. The combined
    # queue/scan journey below exercises real readiness with the full register.
    monkeypatch.setattr(dispatch, "ready", lambda row: True)
    return subscriptions


def observe(
    c, name="alpha", offset=0, status="FAIL", source="realtime", key=None, **kw
):
    return journey.observe(
        c,
        source=source,
        reference=str(key or uuid4()),
        region=REGION,
        target="bucket-" + name,
        control=CHECK,
        version="1",
        observed=timezone.now().replace(microsecond=0)
        - timedelta(days=1)
        + timedelta(seconds=offset),
        status=status,
        severity="critical",
        **kw,
    )


@pytest.mark.parametrize("first", ["scan", "realtime"])
def test_either_journey(monitor, authenticated_client, first):
    c = monitor
    t = c.tenant_id
    key = uuid4()
    initial = observe(c, source=first, key=key)
    observe(c, source=first, key=key)
    assert dispatch.drain(t) == 2
    observe(c, offset=4, source="scan" if first == "realtime" else "realtime")
    observe(c, "bravo", offset=5, source="scan")
    assert dispatch.drain(t) == 1
    assert dispatch.drain(t) == 0
    with rls_transaction(str(t)):
        assert MonitorIssue.objects.filter(tenant_id=t, opened=True).count() == 2
        assert MonitorObservation.objects.filter(tenant_id=t).count() == 3
        assert AlertNotice.objects.filter(tenant_id=t).count() == 3
        rule = AlertRule.objects.get(tenant_id=t, trigger="both")
    assert dispatch.digest(t, rule.pk, initial.observed.date()) == 1
    assert dispatch.digest(t, rule.pk, initial.observed.date()) == 0
    with rls_transaction(str(t)):
        card = AlertNotice.objects.get(
            tenant_id=t, evaluation__event__startswith="digest/"
        )
        assert card.summary["finding_count_total"] == 2
        assert card.summary["sources"] == ["realtime", "scan"]
    timeline = authenticated_client.get(f"{BOX}/{card.pk}/timeline")
    assert timeline.status_code == 200
    assert len(timeline.json()["data"]["attributes"]["issues"]) == 2
    observe(c, offset=6, status="DENIED")
    observe(c, offset=7, status="PASS")
    observe(c, offset=-10)
    assert dispatch.drain(t) == 0
    observe(c, offset=9)
    assert dispatch.drain(t) == 2
    with rls_transaction(str(t)):
        issue = MonitorIssue.objects.get(pk=initial.issue_id)
        assert issue.opened and issue.occurrence == 2
        assert MonitorIssue.objects.get(target__contains="bravo").occurrence == 1
        assert AlertNotice.objects.count() == 6
    stale = write(
        authenticated_client,
        f"{BOX}/{card.pk}/operate",
        {"issue": str(initial.issue_id), "operation": "acknowledge"},
        "monitor-actions",
    )
    assert stale.status_code == 400
    with rls_transaction(str(t)):
        issue.refresh_from_db()
        assert issue.acknowledged_at is None


def test_downgrade_and_legacy(monitor, authenticated_client):
    c = monitor
    observe(c)
    with rls_transaction(str(c.tenant_id)):
        c.policy = {"entitled": False}
        c.save()
    assert dispatch.drain(c.tenant_id) == 0
    legacy = create(authenticated_client)
    assert (
        authenticated_client.get(f"{BASE}/{legacy}").json()["data"]["attributes"][
            "source"
        ]
        == "scan"
    )
    for source in ("realtime", "either", "invalid"):
        assert (
            write(
                authenticated_client,
                BASE,
                {
                    "name": "no access",
                    "trigger": "daily",
                    "source": source,
                    "condition": {
                        "op": "count_gte",
                        "filter": {"severity": ["high"]},
                        "value": 1,
                    },
                },
            ).status_code
            == 400
        )


@pytest.mark.parametrize(
    "bucket,account,expected",
    [
        ((True, True), (False, False), True),
        ((True, False), (False, True), False),
        ((False, True), (True, False), False),
        ((False, False), (True, True), True),
        ((False, True), (False, True), False),
        ((True, False), (True, False), False),
        ((False, False), (False, False), False),
    ],
)
def test_bucket_scope(bucket, account, expected):
    from api.realtime.reader import bucket_block

    def flags(pair):
        return {"IgnorePublicAcls": pair[0], "RestrictPublicBuckets": pair[1]}

    assert bucket_block(flags(bucket), flags(account)) == expected


def test_live_receipt_fanout_once(monitor, monkeypatch):
    from api.models import RealtimeReceipt
    from api.realtime import service
    from api.tests.test_realtime import history, pack, raw
    from botocore.exceptions import ClientError

    t = monitor.tenant_id
    c = monitor
    now = int(timezone.now().timestamp())
    with rls_transaction(str(t)):
        c.inventory.update(success=now, changed=now - 3600)
        c.save()
    data = raw()
    data["eventTime"] = (timezone.now() - timedelta(seconds=3)).isoformat()
    event = service.receive(c, REGION, "queue", pack(data), now)
    assert service.receive(c, REGION, "lookup", history(data), now).pk == event.pk
    reads = []

    def fetch(InstanceIds):
        key = InstanceIds[0]
        reads.append(key)
        if key == "i-02":
            raise ClientError({"Error": {"Code": "AccessDenied"}}, "DescribeInstances")
        if len(reads) == 1:
            raise ClientError({"Error": {"Code": "Throttling"}}, "DescribeInstances")
        return {
            "Reservations": [
                {
                    "OwnerId": c.account,
                    "Instances": [{"InstanceId": key, "PublicIpAddress": "192.0.2.4"}],
                }
            ]
        }

    session = Mock()
    session.client.return_value.describe_instances.side_effect = fetch
    monkeypatch.setattr(worker.time, "sleep", lambda _: None)
    assert worker.process(c, session, event.pk)
    assert not worker.process(c, session, event.pk)
    assert reads == ["i-01", "i-01", "i-02"]
    with rls_transaction(str(t)):
        assert sorted(MonitorObservation.objects.values_list("status", flat=True)) == [
            "DENIED",
            "FAIL",
        ]
        assert (
            RealtimeReceipt.objects.get(pk=event.pk).outcome["outcome"] == "INCOMPLETE"
        )
    assert {c[0] for c in session.client.return_value.method_calls} == {
        "describe_instances"
    }


def test_mute_recovery_and_authority(monitor, authenticated_client):
    c = monitor
    t = c.tenant_id
    item = observe(c)
    assert dispatch.drain(t) == 2
    with rls_transaction(str(t)):
        n = AlertNotice.objects.first()
        owner = n.recipient
        url = f"{BOX}/{n.pk}/operate"
    for action in ("acknowledge", "assign_to_me"):
        res = write(
            authenticated_client,
            url,
            {"issue": str(item.issue_id), "operation": action},
            "monitor-actions",
        )
        assert res.status_code == 200, res.content[:170]
    with rls_transaction(str(t)):
        issue = MonitorIssue.objects.get(pk=item.issue_id)
        assert (
            issue.opened
            and issue.acknowledged_at
            and issue.assigned_to == owner
            and n.read_at is None
        )
        from rest_framework.exceptions import PermissionDenied

        with pytest.raises(PermissionDenied):
            journey.mute(issue, uuid4(), "wrong", None)
        journey.mute(issue, owner, "Reviewing", timezone.now() + timedelta(hours=1))
        assert dispatch.outgoing(t, n)["finding_count_total"] == 0
    assert observe(c, offset=1).decision == "muted"
    with rls_transaction(str(t)):
        journey.mute(issue, owner, "", None)
        assert dispatch.outgoing(t, n)["finding_count_total"] == 0
    assert dispatch.drain(t) == 0
    observe(c, status="PASS", offset=2)
    assert dispatch.drain(t) == 0
    observe(c, offset=3)
    assert dispatch.drain(t) == 2
    with rls_transaction(str(t)):
        assert dispatch.outgoing(t, n)["finding_count_total"] == 0


def test_handoff_transaction_recovery(monitor, monkeypatch):
    c = monitor
    t = c.tenant_id
    item = observe(c)
    original = dispatch.send_to_outbox

    def crash(*args):
        original(*args)
        raise RuntimeError("stop")

    monkeypatch.setattr(dispatch, "send_to_outbox", crash)
    with pytest.raises(RuntimeError):
        dispatch.drain(t)
    with rls_transaction(str(t)):
        item.refresh_from_db()
        assert item.routed_at is None and not AlertNotice.objects.exists()
    monkeypatch.setattr(dispatch, "send_to_outbox", original)
    assert dispatch.drain(t) == 2
    assert dispatch.drain(t) == 0


def test_ambiguous_order_and_partial_observation(monitor):
    c = monitor
    t = c.tenant_id
    item = observe(c)
    assert observe(c, status="PASS").decision == "recheck"
    assert observe(c, status="UNKNOWN", offset=2).decision == "unknown"
    assert dispatch.drain(t) == 0
    with rls_transaction(str(t)):
        issue = MonitorIssue.objects.get(pk=item.issue_id)
        assert issue.opened and issue.recheck


def test_no_delivery_when_not_ready(monitor, monkeypatch):
    monkeypatch.setattr(dispatch, "ready", lambda _: False)
    item = observe(monitor)
    assert dispatch.drain(monitor.tenant_id) == 0
    with rls_transaction(str(monitor.tenant_id)):
        item.refresh_from_db()
        assert item.details["handoff"] == "coverage_pending"


@pytest.mark.parametrize("event_first", [True, False])
def test_queue_scan_handoff_with_two_subscribers(
    subscriptions,
    create_test_user_rbac_no_roles,
    authenticated_client,
    authenticated_client_for_tenant_factory,
    tenants_fixture,
    monkeypatch,
    event_first,
):
    from api import alert_delivery, alerting
    from api.models import (
        Finding,
        RealtimeAttempt,
        RealtimeReceipt,
        Resource,
        Role,
        Scan,
        StateChoices,
        UserRoleRelationship,
    )
    from api.realtime import service
    from api.realtime.reader import FLAGS
    from api.tests.test_realtime import history, pack, raw

    create_test_user_rbac = create_test_user_rbac_no_roles
    c = full_register(subscriptions)
    t = c.tenant_id
    with rls_transaction(str(t)):
        UserRoleRelationship.objects.create(
            user=create_test_user_rbac,
            role=Role.objects.get(tenant_id=t, name="admin"),
            tenant_id=t,
        )
    now = timezone.now()
    ts = int(now.timestamp())
    with rls_transaction(str(t)):
        c.inventory.update(success=ts, changed=ts - 3600)
        c.save()
        main = AlertRule.objects.get(trigger="both")
        main.condition["filter"]["severity"] = ["high"]
        main.save()
        restricted = AlertRule.objects.get(trigger="after_scan")
        restricted.recipients = {
            str(create_test_user_rbac.pk): create_test_user_rbac.email
        }
        restricted.save()
        scan = Scan.objects.create(
            name="Scoped scan",
            provider=c.provider,
            tenant_id=t,
            trigger=Scan.TriggerChoices.MANUAL,
            state=StateChoices.COMPLETED,
            started_at=now - timedelta(seconds=20),
            completed_at=now - timedelta(seconds=15),
        )
        for suffix in ("alpha", "bravo"):
            target = "arn:aws:s3:::bucket-" + suffix
            resource = Resource.objects.create(
                tenant_id=t,
                provider=c.provider,
                uid=target,
                name=suffix,
                region=REGION,
                service="s3",
                type="bucket",
            )
            finding = Finding.objects.create(
                tenant_id=t,
                scan=scan,
                uid=suffix,
                status="FAIL",
                status_extended="Bucket flags missing",
                impact="high",
                severity="high",
                check_id=CHECK,
                first_seen_at=scan.started_at,
            )
            finding.add_resources([resource])

    def ingest():
        d = raw("PutBucketPublicAccessBlock", "s3")
        d.update(
            eventTime=(now - timedelta(seconds=14)).isoformat(),
            requestParameters={"bucketName": "bucket-alpha"},
            responseElements=None,
        )
        receipt = service.receive(c, REGION, "queue", pack(d), ts)
        assert service.receive(c, REGION, "lookup", history(d), ts).pk == receipt.pk
        session = Mock()
        session.client.return_value.get_bucket_location.return_value = {
            "LocationConstraint": REGION
        }
        session.client.return_value.get_public_access_block.return_value = {
            "PublicAccessBlockConfiguration": dict.fromkeys(FLAGS, False)
        }
        return worker.consume(c, session)

    if event_first:
        assert ingest() == 3
        assert alerting.on_scan(t, scan.pk) == 1
    else:
        assert alerting.on_scan(t, scan.pk) == 4
        assert ingest() == 0
    assert alerting.on_scan(t, scan.pk) == 0
    with rls_transaction(str(t)):
        assert (
            RealtimeAttempt.objects.count() == 1232
            and RealtimeReceipt.objects.count() == 616
        )
        assert (
            MonitorIssue.objects.filter(control=CHECK).count() == 2
            and MonitorObservation.objects.filter(issue__control=CHECK).count() == 3
        )
        assert AlertNotice.objects.count() == 4
        n = AlertNotice.objects.get(recipient=create_test_user_rbac.pk)
        assert n.email_status == "queued"
        assert all(
            v.issue.target.endswith("alpha")
            for v in MonitorObservation.objects.filter(pk__in=n.summary["observations"])
        )
        assert AlertNotice.objects.filter(evaluation__rule=main).count() == 2
    assert authenticated_client.get(f"{BOX}/{n.id}/timeline").status_code == 404
    client = authenticated_client_for_tenant_factory(
        create_test_user_rbac, tenants_fixture[0]
    )
    response = client.get(f"{BOX}/{n.id}/timeline")
    assert response.status_code == 200, response.content[:120]
    payload = response.json()["data"]["attributes"]
    (issue,) = payload["issues"]
    assert issue["target"].endswith("alpha") and len(issue["events"]) == 2
    assert all(not e["expired"] for e in issue["events"])
    transport, sender = capture_send(monkeypatch, alert_delivery)
    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "simulator")

    alert_delivery.deliver(t, n.pk)
    alert_delivery.deliver(t, n.pk)
    sender.assert_called_once()
    transport.send_email.assert_called_once()
    message = transport.send_email.call_args.kwargs
    assert message["Destination"]["ToAddresses"] == [alert_delivery.SIMULATOR]
    assert "bucket-alpha" not in str(message)
    assert sender.call_args.args[0] == alert_delivery.SIMULATOR
    assert sender.call_args.args[2]["finding_count_total"] == 1
    with rls_transaction(str(t)):
        n.refresh_from_db()
        assert n.email_status == "simulated"
    assert (
        client.post(
            f"{BOX}/{n.id}/read", data="", content_type="application/vnd.api+json"
        ).status_code
        == 200
    )
    with rls_transaction(str(t)):
        active = MonitorIssue.objects.get(pk=issue["id"])
        assert active.opened and not active.acknowledged_at
        journey.mute(
            active,
            main.author,
            "checking recurrence",
            timezone.now() + timedelta(hours=1),
        )

    def fresh(state, ts):
        return journey.observe(
            c,
            source="realtime",
            reference=uuid4(),
            region=REGION,
            target="bucket-alpha",
            control=CHECK,
            version="1",
            observed=ts,
            status=state,
            severity="high",
        )

    assert fresh("FAIL", timezone.now()).decision == "muted"
    with rls_transaction(str(t)):
        journey.mute(active, main.author, "", None)
    assert fresh("PASS", timezone.now()).decision == "resolved"
    assert fresh("FAIL", now - timedelta(minutes=2)).decision == "late"
    assert dispatch.drain(t) == 0
    assert fresh("FAIL", timezone.now()).decision == "opened"
    assert dispatch.drain(t) == 3
    with rls_transaction(str(t)):
        active.refresh_from_db()
        assert active.occurrence == 2 and active.opened
        assert MonitorIssue.objects.get(target__endswith="bravo").occurrence == 1
        assert AlertNotice.objects.count() == 7
        queued = AlertNotice.objects.get(
            recipient=create_test_user_rbac.pk, email_status="queued"
        )
        from api.models import Membership

        Membership.objects.filter(tenant_id=t, user=create_test_user_rbac).delete()
    alert_delivery.deliver(t, queued.pk)
    sender.assert_called_once()
    transport.send_email.assert_called_once()
    with rls_transaction(str(t)):
        queued.refresh_from_db()
        assert queued.email_status == "suppressed"


@pytest.mark.parametrize("after", ["PASS", "FAIL"])
def test_expiry_requires_fresh_read_and_never_replays_muted_work(monitor, after):
    from api.models import MonitorMute

    t = monitor.tenant_id
    # Apply a mute before the first failure. A check without an outcome is
    # evidence only, so it cannot route a notice.
    row = observe(monitor, status="PENDING")
    with rls_transaction(str(t)):
        actor = AlertRule.objects.first().author
        journey.mute(
            row.issue, actor, "maintenance", timezone.now() + timedelta(hours=1)
        )
    assert observe(monitor, source="scan", offset=1).decision == "muted"
    assert observe(monitor, offset=2).decision == "muted"
    assert dispatch.drain(t) == 0
    with rls_transaction(str(t)):
        MonitorMute.objects.filter(tenant_id=t).update(
            expires_at=timezone.now() - timedelta(minutes=1)
        )
        row.issue.refresh_from_db()
        assert row.issue.recheck and not journey.current_mute(row.issue, timezone.now())
    assert dispatch.drain(t) == 0
    current = observe(monitor, offset=3, status=after)
    assert dispatch.drain(t) == (2 if after == "FAIL" else 0)
    assert dispatch.drain(t) == 0
    with rls_transaction(str(t)):
        assert MonitorObservation.objects.filter(decision="muted").count() == 2
        for notice in AlertNotice.objects.all():
            assert notice.summary["observations"] == [str(current.pk)]


def test_split_network_context_and_account_flags(monitor):
    from api.realtime.catalog import OPERATIONS
    from api.realtime.reader import read

    event = Mock(operation="AuthorizeSecurityGroupIngress", region=REGION)
    session = Mock()
    ec2 = session.client.return_value
    rule = {
        "IpProtocol": "tcp",
        "FromPort": 443,
        "ToPort": 443,
        "IpRanges": [{"CidrIp": "0.0.0.0/1"}, {"CidrIp": "128.0.0.0/1"}],
        "Ipv6Ranges": [],
    }
    target = "sg-0123"
    group = {"GroupId": target, "OwnerId": monitor.account, "IpPermissions": [rule]}
    ec2.describe_security_groups.return_value = {"SecurityGroups": [group]}
    nic = {"InterfaceType": "interface", "Groups": [{"GroupId": target}]}
    ec2.describe_network_interfaces.return_value = {"NetworkInterfaces": [nic]}

    def evaluate():
        return read(session, monitor, event, OPERATIONS[event.operation], target)[0]

    assert evaluate() == "FAIL"
    nic["InterfaceType"] = "vpc_endpoint"
    assert evaluate() == "PASS"
    rule["PrefixListIds"] = [{"PrefixListId": "pl-test"}]
    assert evaluate() == "UNKNOWN"
    event.operation = "PutAccountPublicAccessBlock"
    target = monitor.account
    ec2.get_public_access_block.return_value = {
        "PublicAccessBlockConfiguration": {
            "RestrictPublicBuckets": True,
            "IgnorePublicAcls": True,
            "BlockPublicAcls": False,
            "BlockPublicPolicy": False,
        }
    }
    assert evaluate() == "PASS"


def test_no_subscriber_and_incompatible_evidence(monitor, tenants_fixture):
    t = monitor.tenant_id
    with rls_transaction(str(t)):
        AlertRule.objects.filter(tenant_id=t).update(enabled=False)
    row = observe(monitor)
    assert dispatch.drain(t) == 0
    with rls_transaction(str(t)):
        row.refresh_from_db()
        assert row.details["handoff"] == "no_subscription"

    other = journey.observe(
        monitor,
        source="scan",
        reference=uuid4(),
        region=REGION,
        target=row.issue.target,
        control=CHECK,
        version="2",
        observed=timezone.now(),
        status="PASS",
        severity="critical",
    )
    with rls_transaction(str(t)):
        assert row.issue_id != other.issue_id
        row.issue.refresh_from_db()
        assert row.issue.opened


def test_monitor_tables_enforce_postgres_isolation(monitor, tenants_fixture):
    from api.models import MonitorMute
    from django.db import DatabaseError, connection, transaction

    t = monitor.tenant_id
    other = tenants_fixture[1].pk
    assert other != t
    row = observe(monitor)
    with rls_transaction(str(t)):
        actor = AlertRule.objects.first().author
        journey.mute(row.issue, actor, "review", timezone.now() + timedelta(hours=1))
        mute = MonitorMute.objects.get(issue_id=row.issue_id)
    # Migrations and fixtures run as a privileged database owner. Exercise
    # the actual policies as a user who cannot bypass row security.
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL ROLE test")
        cursor.execute(
            "SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user"
        )
        assert cursor.fetchone() == (False, False)
    for model, pk in (
        (MonitorObservation, row.pk),
        (MonitorIssue, row.issue_id),
        (MonitorMute, mute.pk),
    ):
        with rls_transaction(str(t)):
            assert model.objects.filter(pk=pk).exists()
            with pytest.raises(DatabaseError), transaction.atomic():
                model.objects.filter(pk=pk).update(tenant_id=other)
        with rls_transaction(str(other)):
            assert not model.objects.filter(pk=pk).exists()
            assert model.objects.filter(pk=pk).update(updated_at=timezone.now()) == 0


def test_digest_waits_for_drain(monitor):
    a = observe(monitor)
    observe(monitor, "bravo")
    with rls_transaction(str(monitor.tenant_id)):
        rule = AlertRule.objects.get(trigger="both")
    dispatch.drain(monitor.tenant_id, limit=1)
    assert dispatch.digest(monitor.tenant_id, rule.pk, a.observed.date()) == 0
    dispatch.drain(monitor.tenant_id)
    assert dispatch.digest(monitor.tenant_id, rule.pk, a.observed.date()) == 1
    with rls_transaction(str(monitor.tenant_id)):
        notice = AlertNotice.objects.get(evaluation__event__startswith="digest/")
        assert notice.summary["finding_count_total"] == 2


@pytest.mark.parametrize("mode", ["disabled", "observe"])
def test_no_reader_or_delivery_outside_monitor(monitor, mode):
    from api.realtime import service
    from api.tests.test_realtime import pack, raw

    c = monitor
    t = c.tenant_id
    ts = int(timezone.now().timestamp())
    with rls_transaction(str(t)):
        c.policy["mode"] = mode
        c.inventory.update(success=ts, changed=ts - 3600)
        c.save()
    data = raw()
    data["eventTime"] = (timezone.now() - timedelta(seconds=3)).isoformat()
    service.receive(c, REGION, "queue", pack(data), ts)
    session = Mock()
    assert worker.consume(c, session) == 0
    session.client.assert_not_called()
    with rls_transaction(str(t)):
        assert MonitorObservation.objects.filter(status=mode.upper()).count() == 2
        assert not AlertNotice.objects.exists()


@pytest.mark.parametrize("source", ["realtime", "either"])
@pytest.mark.parametrize("trigger", ["daily", "after_scan", "both"])
def test_subscription_matrix(monitor, source, trigger):
    t = monitor.tenant_id
    with rls_transaction(str(t)):
        AlertRule.objects.filter(trigger="after_scan").update(enabled=False)
        rule = AlertRule.objects.get(trigger="both")
        rule.source = source
        rule.trigger = trigger
        rule.save()
    first = observe(monitor, source="scan")
    a = dispatch.drain(t)
    assert a == int(source == "either" and trigger != "daily")
    observe(monitor, offset=1)
    b = dispatch.drain(t)
    assert a + b == int(trigger != "daily")
    assert dispatch.digest(t, rule.pk, first.observed.date()) == int(
        trigger != "after_scan"
    )
    with rls_transaction(str(t)):
        for n in AlertNotice.objects.filter(evaluation__event__startswith="digest/"):
            assert n.summary["sources"] == (
                ["realtime"] if source == "realtime" else ["realtime", "scan"]
            )


def test_startup_verifies_all_monitor_tables():
    from api.management.commands.agent_database import (
        IDENTITY,
        REALTIME_TABLES,
        RESTRICTED,
    )
    from api.models import MonitorMute

    evidence = {
        model._meta.db_table
        for model in (MonitorIssue, MonitorObservation, MonitorMute)
    }
    assert evidence <= REALTIME_TABLES
    assert evidence <= RESTRICTED
    assert evidence.isdisjoint(IDENTITY)
