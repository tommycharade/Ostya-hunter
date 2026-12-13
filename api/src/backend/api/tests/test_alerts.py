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
