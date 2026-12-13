import json
from datetime import timedelta
from uuid import uuid4

import pytest
from api.db_utils import rls_transaction
from django.utils import timezone

pytestmark = pytest.mark.django_db
BASE = "/api/v1/alerts/rules"
BOX = "/api/v1/alerts/inbox"
COND = {"op": "count_gte", "value": 1, "filter": {"severity": ["critical"]}}


def write(client, path, attrs, kind="alert-rules", patch=False):
    data = {"type": kind, "attributes": attrs}
    if patch:
        data["id"] = path.rsplit("/", 1)[1]
    return (client.patch if patch else client.post)(
        path, data=json.dumps({"data": data}), content_type="application/vnd.api+json"
    )


def create(client, **kwargs):
    attrs = {"name": "Important", "trigger": "both", "condition": COND}
    attrs.update(kwargs)
    response = write(client, BASE, attrs)
    assert response.status_code == 201, response.content[:250]
    return response.json()["data"]["id"]


def test_rule_api(authenticated_client, tenants_fixture):
    from api.models import AlertRule

    c = authenticated_client
    key = create(c)
    assert c.get(BASE).json()["data"][0]["id"] == key
    assert write(c, BASE + "/" + key, {"enabled": False}, patch=True).status_code == 200
    with rls_transaction(str(tenants_fixture[1].pk)):
        other = AlertRule.objects.create(
            tenant_id=tenants_fixture[1].pk,
            author=uuid4(),
            name="Other",
            trigger="daily",
            condition=COND,
        )
    assert c.get(BASE + "/" + str(other.id)).status_code == 404
    assert c.delete(BASE + "/" + str(other.id)).status_code == 404
    assert c.delete(BASE + "/" + key).status_code == 204


def test_unsupported_and_foreign(authenticated_client):
    c = authenticated_client
    for extra in (
        {"tenant_id": str(uuid4())},
        {"recipient_emails": ["other@example.org"]},
        {"trigger": "never"},
        {"condition": {"op": "any", "filter": {"status": ["PASS"]}}},
        {"condition": {"op": "any", "filter": {"provider_id": [str(uuid4())]}}},
    ):
        assert (
            write(
                c,
                BASE,
                {**{"name": "Test", "trigger": "both", "condition": COND}, **extra},
            ).status_code
            == 400
        )


def test_no_permission(authenticated_client_no_permissions_rbac):
    assert authenticated_client_no_permissions_rbac.get(BASE).status_code == 403


def test_flow(authenticated_client, findings_fixture, create_test_user):
    from api.alerting import evaluate, on_scan
    from api.models import AlertRule, Finding, Scan

    c = authenticated_client
    row = findings_fixture[0]
    tenant = row.tenant_id
    with rls_transaction(str(tenant)):
        scan = row.scan
        Finding.objects.filter(scan=scan).exclude(pk=row.pk).update(muted=True)
        Scan.objects.filter(tenant_id=tenant).exclude(pk=scan.pk).update(
            completed_at=None
        )
    seeded = write(
        c,
        BASE + "/seed",
        {
            "filter_bag": {
                "filter[severity__in]": "critical",
                "filter[status__in]": "FAIL",
            }
        },
        "alert-rule-seedings",
    )
    assert seeded.status_code == 200, seeded.content
    assert seeded.json()["data"]["attributes"]["condition"] == COND

    def count():
        p = write(c, BASE + "/preview", {"condition": COND}, "alert-rule-previews")
        assert p.status_code == 200, p.content
        return p.json()["data"]["attributes"]["summary"]["finding_count_total"]

    assert count() == 1
    with rls_transaction(str(tenant)):
        for status, muted in [("PASS", False), ("MANUAL", False), ("FAIL", True)]:
            Finding.objects.filter(pk=row.pk).update(status=status, muted=muted)
            assert count() == 0
        Finding.objects.filter(pk=row.pk).update(status="FAIL", muted=False)
    key = create(c, recipient_emails=[create_test_user.email])
    assert on_scan(tenant, scan.pk) == 0
    yesterday = timezone.now() - timedelta(days=1)
    with rls_transaction(str(tenant)):
        AlertRule.objects.filter(pk=key).update(
            updated_at=yesterday - timedelta(minutes=5)
        )
        Scan.objects.filter(pk=scan.pk).update(completed_at=yesterday)
    assert on_scan(tenant, scan.pk) == 1
    assert on_scan(tenant, scan.pk) == 0
    assert evaluate(tenant, key, day=yesterday.date()) == 1
    assert evaluate(tenant, key, day=yesterday.date()) == 0
    inbox = c.get(BOX).json()["data"]
    assert len(inbox) == 2
    assert all(n["attributes"]["summary"]["finding_count_total"] == 1 for n in inbox)
    assert (
        c.post(
            BOX + "/" + inbox[0]["id"] + "/read",
            data="",
            content_type="application/vnd.api+json",
        ).status_code
        == 200
    )
    assert c.get(BOX).json()["data"][0]["attributes"]["read_at"]


@pytest.fixture
def pending(authenticated_client, findings_fixture, create_test_user):
    from api.alerting import on_scan
    from api.models import AlertNotice, AlertRule, Scan

    row = findings_fixture[0]
    tenant = row.tenant_id
    c = authenticated_client
    key = create(c, recipient_emails=[create_test_user.email], trigger="after_scan")
    with rls_transaction(str(tenant)):
        Scan.objects.filter(tenant_id=tenant).exclude(pk=row.scan_id).update(
            completed_at=None
        )
        Scan.objects.filter(pk=row.scan_id).update(completed_at=timezone.now())
    assert on_scan(tenant, row.scan_id) == 1
    with rls_transaction(str(tenant)):
        return (
            tenant,
            AlertRule.objects.get(pk=key),
            AlertNotice.objects.get(tenant_id=tenant),
        )


def test_rls_all_tables(pending, tenants_fixture):
    from api.models import AlertEvaluation, AlertNotice, AlertRule
    from django.db import DatabaseError, connection, transaction

    tenant, rule, n = pending
    other = tenants_fixture[1].pk
    assert tenant != other
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL ROLE test")
    with rls_transaction(str(tenant)):
        assert AlertNotice.objects.filter(pk=n.pk).exists()
        assert AlertNotice.objects.filter(pk=n.pk).update(read_at=timezone.now()) == 1
        with pytest.raises(DatabaseError), transaction.atomic():
            AlertRule.objects.create(
                tenant_id=other,
                name="Bad",
                trigger="daily",
                author=rule.author,
                condition=COND,
            )
    with rls_transaction(str(other)):
        for cls, key in [
            (AlertRule, rule.pk),
            (AlertEvaluation, n.evaluation_id),
            (AlertNotice, n.pk),
        ]:
            assert not cls.objects.filter(pk=key).exists()
        assert AlertNotice.objects.filter(pk=n.pk).update(read_at=timezone.now()) == 0


def test_simulator_is_pinned_and_deduplicated(pending, monkeypatch):
    from unittest.mock import Mock

    from api import alert_delivery as delivery

    tenant, _, n = pending
    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "simulator")
    sender = Mock(return_value="accepted-test")
    monkeypatch.setattr(delivery, "send", sender)
    assert delivery.reconcile(tenant) == 0
    assert delivery.reconcile(tenant) == 0
    sender.assert_called_once_with(delivery.SIMULATOR, "simulator", n.summary)
    with rls_transaction(str(tenant)):
        n.refresh_from_db()
        assert (
            n.message_id == "accepted-test"
            and n.attempts == 1
            and n.email_status == "simulated"
        )


@pytest.mark.parametrize(
    "change",
    ["role", "deleted", "disabled", "email", "unverified", "visibility", "inactive"],
)
def test_recheck_access(
    pending, change, monkeypatch, create_test_user, authenticated_client
):
    from unittest.mock import Mock

    from api import alert_delivery as delivery
    from api.models import Membership, Role

    tenant, rule, n = pending
    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "ses")
    monkeypatch.setattr(delivery, "verified", lambda *a: change != "unverified")
    sender = Mock()
    monkeypatch.setattr(delivery, "send", sender)
    with rls_transaction(str(tenant)):
        if change == "role":
            Role.objects.filter(tenant_id=tenant).update(manage_alerts=False)
        if change == "disabled":
            rule.enabled = False
            rule.save()
        if change == "deleted":
            Membership.objects.filter(tenant_id=tenant, user_id=n.recipient).delete()
        if change == "inactive":
            create_test_user.is_active = False
            create_test_user.save()
        if change == "email":
            create_test_user.email = "reassigned@example.org"
            create_test_user.save()
        if change == "visibility":
            Role.objects.filter(tenant_id=tenant).update(unlimited_visibility=False)
            assert authenticated_client.get(BOX).json()["data"] == []
    delivery.deliver(tenant, n.pk)
    sender.assert_not_called()
    with rls_transaction(str(tenant)):
        n.refresh_from_db()
        assert n.email_status == "suppressed"


def test_throttle_exhaustion_and_unknown(pending, monkeypatch):
    from unittest.mock import Mock

    from api import alert_delivery as delivery
    from botocore.exceptions import ClientError

    tenant, _, n = pending
    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "simulator")
    send = Mock(
        side_effect=ClientError(
            {"Error": {"Code": "TooManyRequestsException"}}, "SendEmail"
        )
    )
    monkeypatch.setattr(delivery, "send", send)
    for status in ("retry", "retry", "failed"):
        delivery.deliver(tenant, n.pk)
        delivery.deliver(tenant, n.pk)
        with rls_transaction(str(tenant)):
            n.refresh_from_db()
            assert n.email_status == status
            n.retry_at = timezone.now()
            n.save()
    assert send.call_count == 3


def test_unknown_acceptance_never_retried(pending, monkeypatch):
    from unittest.mock import Mock

    from api import alert_delivery as delivery

    tenant, _, n = pending
    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "simulator")
    send = Mock(side_effect=TimeoutError())
    monkeypatch.setattr(delivery, "send", send)
    delivery.reconcile(tenant)
    delivery.reconcile(tenant)
    send.assert_called_once()
    with rls_transaction(str(tenant)):
        n.refresh_from_db()
        assert n.email_status == "unknown"


def test_inbox_scope_and_unread(pending, authenticated_client):
    from api.models import AlertNotice

    tenant, _, n = pending
    c = authenticated_client
    with rls_transaction(str(tenant)):
        forbidden = AlertNotice.objects.create(
            tenant_id=tenant,
            evaluation_id=n.evaluation_id,
            recipient=uuid4(),
            providers=n.providers,
            summary=n.summary,
            title="other",
        )
    assert c.get(f"{BOX}/{forbidden.pk}").status_code == 404
    assert (
        c.post(
            f"{BOX}/{forbidden.pk}/read",
            data="",
            content_type="application/vnd.api+json",
        ).status_code
        == 404
    )
    assert len(c.get(BOX + "?filter[unread]=true").json()["data"]) == 1
    for i in range(2):
        assert (
            c.post(
                f"{BOX}/{n.pk}/read", data="", content_type="application/vnd.api+json"
            ).status_code
            == 200
        )
    assert not c.get(BOX + "?filter[unread]=true").json()["data"]


def test_email_sends_one_minimal_message_to_verified_member(
    pending, monkeypatch, create_test_user
):
    from unittest.mock import Mock

    from allauth.account.models import EmailAddress
    from api import alert_delivery as delivery

    tenant, rule, n = pending
    EmailAddress.objects.update_or_create(
        user=create_test_user, email=create_test_user.email, defaults={"verified": True}
    )
    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "ses")
    monkeypatch.setenv("OSTYA_ALERT_SES_REGION", "eu-west-1")
    monkeypatch.setenv("OSTYA_ALERT_FROM", "alerts@example.org")
    monkeypatch.setenv("OSTYA_ALERT_ORIGIN", "https://preview.example.org")
    session = Mock()
    monkeypatch.setattr(delivery.boto3.session, "Session", session)
    send = session.return_value.client.return_value.send_email
    send.return_value = {"MessageId": "verified"}
    delivery.deliver(tenant, n.pk)
    delivery.deliver(tenant, n.pk)
    send.assert_called_once()
    message = send.call_args.kwargs
    assert message["Destination"] == {"ToAddresses": [create_test_user.email.lower()]}
    body = message["Content"]["Simple"]["Body"]["Text"]["Data"]
    assert "https://preview.example.org/alerts/inbox" in body
    for key in [rule.name, str(tenant), str(n.pk), *n.providers]:
        assert key not in body
    with rls_transaction(str(tenant)):
        n.refresh_from_db()
        assert n.email_status == "accepted"


def test_repeated_tick_and_inbox_only(
    authenticated_client, findings_fixture, monkeypatch
):
    from api.alert_delivery import tick
    from api.models import AlertNotice, Scan

    monkeypatch.delenv("OSTYA_ALERT_EMAIL_MODE", raising=False)
    tenant = findings_fixture[0].tenant_id
    key = create(authenticated_client, trigger="after_scan")
    with rls_transaction(str(tenant)):
        Scan.objects.filter(tenant_id=tenant).update(completed_at=None)
        scan = Scan.objects.filter(pk=findings_fixture[0].scan_id)
        scan.update(state="failed", completed_at=timezone.now())
    assert tick() == (0, 0)
    with rls_transaction(str(tenant)):
        scan.update(state="completed")
    assert tick() == (1, 0)
    assert tick() == (0, 0)
    with rls_transaction(str(tenant)):
        assert (
            AlertNotice.objects.get(evaluation__rule_id=key).email_status
            == "in_app_only"
        )


def test_disabled_rule_and_foreign_provider(authenticated_client, findings_fixture):
    from api.alerting import on_scan
    from api.models import Scan

    row = findings_fixture[0]
    condition = {**COND, "filter": {"provider_id": [str(uuid4())]}}
    assert (
        write(
            authenticated_client,
            BASE,
            {"name": "Out of scope", "condition": condition, "trigger": "both"},
        ).status_code
        == 400
    )
    create(authenticated_client, enabled=False)
    with rls_transaction(str(row.tenant_id)):
        Scan.objects.filter(pk=row.scan_id).update(completed_at=timezone.now())
    assert not on_scan(row.tenant_id, row.scan_id)


def test_current_address_verification(authenticated_client, create_test_user):
    from allauth.account.models import EmailAddress

    user = create_test_user
    address = EmailAddress.objects.update_or_create(
        user=user, email=user.email, defaults={"verified": False}
    )[0]
    EmailAddress.objects.create(user=user, email="former@example.org", verified=True)

    def status():
        members = authenticated_client.get("/api/v1/alerts/recipients").json()["data"]
        return next(
            m["attributes"]["status"] for m in members if m["id"] == str(user.pk)
        )

    assert status() == "pending"
    address.verified = True
    address.save()
    assert status() == "confirmed"
    user.email = "changed@example.org"
    user.save()
    assert status() == "pending"


def test_recipient_scope(authenticated_client, tenants_fixture):
    from api.models import Membership, User

    path = "/api/v1/alerts/recipients"
    foreign = User.objects.create_user(name="Elsewhere", email="foreign@example.org")
    Membership.objects.create(
        tenant=tenants_fixture[1], user=foreign, role=Membership.RoleChoices.OWNER
    )
    result = authenticated_client.get(path)
    assert result.status_code == 200
    assert str(foreign.pk) not in str(result.json())


def test_recipient_permission(authenticated_client_no_permissions_rbac):
    assert (
        authenticated_client_no_permissions_rbac.get(
            "/api/v1/alerts/recipients"
        ).status_code
        == 403
    )


@pytest.fixture
def simulated_sender(monkeypatch):
    from unittest.mock import Mock

    from api import alert_delivery

    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "simulator")
    sender = Mock(return_value="receipt")
    monkeypatch.setattr(alert_delivery, "send", sender)
    return sender


def edit_rule(client, rule, **changes):
    response = write(client, f"{BASE}/{rule.pk}", changes, patch=True)
    assert response.status_code == 200
    return response.json()["data"]["attributes"]


def test_display_edits_keep_queued_email(
    pending, authenticated_client, simulated_sender
):
    from api import alert_delivery

    tenant, rule, notice = pending
    edit_rule(authenticated_client, rule, description="On call")
    result = edit_rule(
        authenticated_client,
        rule,
        name="New label",
        condition=COND,
        trigger="after_scan",
        recipient_emails=list(rule.recipients.values()),
        enabled=True,
    )
    assert result["name"] == "New label"
    assert "policy_changed_at" not in result
    alert_delivery.deliver(tenant, notice.pk)
    simulated_sender.assert_called_once_with(
        alert_delivery.SIMULATOR, "simulator", notice.summary
    )
    with rls_transaction(str(tenant)):
        rule.refresh_from_db()
        notice.refresh_from_db()
        assert rule.updated_at > notice.inserted_at
        assert notice.title == "Important"


@pytest.mark.parametrize(
    "change,restore",
    [
        ({"enabled": False}, {"enabled": True}),
        ({"trigger": "daily"}, {"trigger": "after_scan"}),
        (
            {"condition": {**COND, "filter": {"severity": ["medium"]}}},
            {"condition": COND},
        ),
        ({"recipient_emails": []}, None),
    ],
)
def test_policy_changes_invalidate_old_jobs(
    pending, authenticated_client, simulated_sender, change, restore
):
    from api.alert_delivery import deliver

    tenant, rule, notice = pending
    edit_rule(authenticated_client, rule, **change)
    edit_rule(
        authenticated_client,
        rule,
        **(restore or {"recipient_emails": list(rule.recipients.values())}),
    )
    deliver(tenant, notice.pk)
    simulated_sender.assert_not_called()
    with rls_transaction(str(tenant)):
        notice.refresh_from_db()
        assert notice.email_status == "suppressed"


def test_description_preserves_scan_and_digest_catch_up(
    authenticated_client, findings_fixture
):
    from api.alert_delivery import reconcile
    from api.models import AlertRule, Scan

    row = findings_fixture[0]
    tenant = row.tenant_id
    key = create(authenticated_client)
    yesterday = timezone.now() - timedelta(days=1)
    with rls_transaction(str(tenant)):
        AlertRule.objects.filter(pk=key).update(
            updated_at=yesterday - timedelta(minutes=2)
        )
        rule = AlertRule.objects.get(pk=key)
        Scan.objects.filter(tenant_id=tenant).update(completed_at=None)
        Scan.objects.filter(pk=row.scan_id).update(completed_at=yesterday)
    edit_rule(authenticated_client, rule, description="Reviewed")
    assert reconcile(tenant) == 2
    assert reconcile(tenant) == 0


@pytest.mark.parametrize(
    "scenario", ["mute", "replacement", "deleted", "legacy", "retry"]
)
def test_no_remaining_original_matches(
    pending, findings_fixture, simulated_sender, scenario
):
    from api.alert_delivery import deliver
    from api.models import AlertNotice, Finding
    from botocore.exceptions import ClientError

    tenant, _, notice = pending
    row, other = findings_fixture
    if scenario == "retry":
        simulated_sender.side_effect = ClientError(
            {"Error": {"Code": "Throttling"}}, "SendEmail"
        )
        deliver(tenant, notice.pk)
        simulated_sender.assert_called_once()
        simulated_sender.reset_mock()
    with rls_transaction(str(tenant)):
        if scenario == "legacy":
            AlertNotice.objects.filter(pk=notice.pk).update(delivery_finding_ids=None)
        elif scenario == "deleted":
            Finding.objects.filter(pk=row.pk).delete()
        else:
            Finding.objects.filter(pk=row.pk).update(muted=True)
            if scenario == "replacement":
                Finding.objects.filter(pk=other.pk).update(
                    muted=False, severity="critical"
                )
            if scenario == "retry":
                AlertNotice.objects.filter(pk=notice.pk).update(retry_at=timezone.now())
    deliver(tenant, notice.pk)
    simulated_sender.assert_not_called()
    with rls_transaction(str(tenant)):
        notice.refresh_from_db()
        assert notice.email_status == "suppressed"
        assert notice.attempts == int(scenario == "retry")
        assert notice.summary["finding_count_total"] == 1


def test_partial_mute_preserves_inbox_and_sends_only_remaining_matches(
    authenticated_client, findings_fixture, create_test_user, simulated_sender
):
    from api import alert_delivery, alerting
    from api.models import AlertNotice, Finding, Scan

    row, other = findings_fixture
    tenant = row.tenant_id
    create(
        authenticated_client,
        trigger="after_scan",
        recipient_emails=[create_test_user.email],
        condition={**COND, "filter": {"severity": ["critical", "medium"]}},
    )
    with rls_transaction(str(tenant)):
        Finding.objects.filter(pk=other.pk).update(muted=False)
        Scan.objects.filter(pk=row.scan_id).update(completed_at=timezone.now())
    assert alerting.on_scan(tenant, row.scan_id) == 1
    with rls_transaction(str(tenant)):
        notice = AlertNotice.objects.get(tenant_id=tenant)
        Finding.objects.filter(pk=row.pk).update(muted=True)
    alert_delivery.deliver(tenant, notice.pk)
    simulated_sender.assert_called_once_with(
        alert_delivery.SIMULATOR,
        "simulator",
        {
            "finding_count_total": 1,
            "counts_by_severity": {"medium": 1},
            "top_severity": "medium",
        },
    )
    inbox = authenticated_client.get(BOX).json()["data"][0]["attributes"]
    assert inbox["summary"]["finding_count_total"] == 2
    assert "delivery_finding_ids" not in inbox
    assert str(row.pk) not in str(inbox)
    assert str(other.pk) not in str(inbox)


def test_directory_is_one_query_and_uses_current_address(
    pending, create_test_user, django_assert_num_queries
):
    from allauth.account.models import EmailAddress
    from api.alerting import recipient_directory
    from api.models import Membership, User

    tenant, _, _ = pending
    user = create_test_user
    EmailAddress.objects.update_or_create(
        user=user, email=user.email, defaults={"verified": True}
    )
    User.objects.filter(pk=user.pk).update(email=user.email.upper())
    with django_assert_num_queries(1):
        assert {m.user_id: m.email_verified for m in recipient_directory(tenant)}[
            user.pk
        ]

    for i in range(6):
        member = User.objects.create_user(
            name="Member", email=f"member{i}@example.org", is_active=i != 5
        )
        Membership.objects.create(tenant_id=tenant, user=member)
    with django_assert_num_queries(1):
        result = {m.user.email: m.email_verified for m in recipient_directory(tenant)}
    assert result[user.email.upper()]
    assert "member5@example.org" not in result
    assert all(result[f"member{i}@example.org"] is False for i in range(5))


def test_filter_display_order_does_not_invalidate_email(
    authenticated_client, findings_fixture, create_test_user, simulated_sender
):
    from api import alert_delivery, alerting
    from api.models import AlertNotice, AlertRule, Scan

    row = findings_fixture[0]
    tenant = row.tenant_id
    key = create(
        authenticated_client,
        trigger="after_scan",
        recipient_emails=[create_test_user.email],
        condition={**COND, "filter": {"severity": ["critical", "medium"]}},
    )
    with rls_transaction(str(tenant)):
        rule = AlertRule.objects.get(pk=key)
        Scan.objects.filter(pk=row.scan_id).update(completed_at=timezone.now())
    assert alerting.on_scan(tenant, row.scan_id) == 1
    with rls_transaction(str(tenant)):
        notice = AlertNotice.objects.get(tenant_id=tenant)
    edit_rule(
        authenticated_client,
        rule,
        condition={**COND, "filter": {"severity": ["medium", "critical", "medium"]}},
    )
    alert_delivery.deliver(tenant, notice.pk)
    simulated_sender.assert_called_once_with(
        alert_delivery.SIMULATOR, "simulator", notice.summary
    )


def test_wrong_tenant_cannot_claim_or_read_snapshot(
    pending, tenants_fixture, simulated_sender
):
    from api.alert_delivery import deliver, delivery_summary

    tenant, _, notice = pending
    other = tenants_fixture[1].pk
    assert tenant != other
    with rls_transaction(str(tenant)):
        assert delivery_summary(tenant, notice)["finding_count_total"] == 1
    with rls_transaction(str(other)):
        assert delivery_summary(other, notice)["finding_count_total"] == 0
    deliver(other, notice.pk)
    simulated_sender.assert_not_called()
    with rls_transaction(str(tenant)):
        notice.refresh_from_db()
        assert notice.email_status == "queued"
        assert notice.attempts == 0


def test_inbox_only_stores_no_delivery_snapshot(authenticated_client, findings_fixture):
    from api.alerting import on_scan
    from api.models import AlertNotice, Scan

    row = findings_fixture[0]
    create(authenticated_client, trigger="after_scan")
    with rls_transaction(str(row.tenant_id)):
        Scan.objects.filter(pk=row.scan_id).update(completed_at=timezone.now())
    assert on_scan(row.tenant_id, row.scan_id) == 1
    with rls_transaction(str(row.tenant_id)):
        assert (
            AlertNotice.objects.get(tenant_id=row.tenant_id).delivery_finding_ids
            is None
        )


def test_worker_only_fields_are_never_writable(pending, authenticated_client):
    _, rule, _ = pending
    for key in ("policy_changed_at", "delivery_finding_ids"):
        result = write(
            authenticated_client, f"{BASE}/{rule.pk}", {key: None}, patch=True
        )
        assert result.status_code == 400


def test_verified_and_pending_members_share_inbox_eligibility_only(
    authenticated_client,
    findings_fixture,
    create_test_user,
    monkeypatch,
    simulated_sender,
):
    from allauth.account.models import EmailAddress
    from api import alert_delivery, alerting
    from api.models import (
        AlertNotice,
        Membership,
        Role,
        Scan,
        User,
        UserRoleRelationship,
    )

    row = findings_fixture[0]
    tenant = row.tenant_id
    author = create_test_user
    member = User.objects.create_user(name="Recipient", email="recipient@example.org")
    Membership.objects.create(tenant_id=tenant, user=member)
    with rls_transaction(str(tenant)):
        role = Role.objects.create(
            tenant_id=tenant, name="Recipient", unlimited_visibility=True
        )
        UserRoleRelationship.objects.create(user=member, role=role, tenant_id=tenant)
    EmailAddress.objects.update_or_create(
        user=author, email=author.email, defaults={"verified": True}
    )
    EmailAddress.objects.update_or_create(
        user=member, email=member.email, defaults={"verified": False}
    )
    recipients = authenticated_client.get("/api/v1/alerts/recipients").json()["data"]
    statuses = {entry["id"]: entry["attributes"]["status"] for entry in recipients}
    assert statuses[str(author.pk)] == "confirmed"
    assert statuses[str(member.pk)] == "pending"
    create(
        authenticated_client,
        trigger="after_scan",
        recipient_emails=[author.email, member.email],
    )
    with rls_transaction(str(tenant)):
        Scan.objects.filter(pk=row.scan_id).update(completed_at=timezone.now())
    assert alerting.on_scan(tenant, row.scan_id) == 2
    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "ses")
    with rls_transaction(str(tenant)):
        notices = {n.recipient: n for n in AlertNotice.objects.filter(tenant_id=tenant)}
    for notice in notices.values():
        alert_delivery.deliver(tenant, notice.pk)
    simulated_sender.assert_called_once_with(
        author.email.lower(), "ses", notices[author.pk].summary
    )
    with rls_transaction(str(tenant)):
        assert (
            alerting.visible_notices(tenant, member).get().email_status == "suppressed"
        )
        assert alerting.visible_notices(tenant, author).get().email_status == "accepted"
