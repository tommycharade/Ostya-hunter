"""Check Milestone 1 expected outcomes on disposable fixtures. No send or AWS access."""

from datetime import timedelta
from unittest.mock import Mock

import pytest
from api import alert_delivery, alerting
from api.db_utils import rls_transaction
from api.models import AlertEvaluation, AlertRule, Finding, Scan
from api.tests.test_alerts import BASE, BOX, COND, create, write
from api.tests.test_alerts import pending as pending
from django.utils import timezone

pytestmark = pytest.mark.django_db


def preview(client, cond=COND):
    r = write(client, BASE + "/preview", {"condition": cond}, "alert-rule-previews")
    assert r.status_code == 200
    return r.json()["data"]["attributes"]


def test_alerts_cannot_accept_realtime_or_slack(authenticated_client):
    for k, v in (
        ("trigger", "realtime"),
        ("slack_channels", ["channel"]),
        ("source", "either"),
    ):
        r = write(
            authenticated_client,
            BASE,
            {"name": "Demo", "trigger": "both", "condition": COND, k: v},
        )
        assert r.status_code == 400


def test_seeding_requires_scope_review(authenticated_client):
    r = write(
        authenticated_client,
        BASE + "/seed",
        {
            "filter_bag": {
                "filter[severity__in]": "critical",
                "filter[scan__in]": "one",
                "filter[status__in]": "PASS",
                "filter[resource_tags]": "team",
            }
        },
        "alert-rule-seedings",
    )
    assert r.status_code == 200
    result = r.json()["data"]["attributes"]
    assert result["condition"]["filter"] == COND["filter"]
    assert len(result["omissions"]) == 3
    assert (
        write(
            authenticated_client,
            BASE,
            {"name": "Draft", "trigger": "both", "condition": result["condition"]},
        ).status_code
        == 400
    )


def test_no_scan_differs_from_pass_only(authenticated_client, findings_fixture):
    row = findings_fixture[0]
    with rls_transaction(str(row.tenant_id)):
        Finding.objects.filter(tenant_id=row.tenant_id).update(status="PASS")
    a = preview(authenticated_client)
    with rls_transaction(str(row.tenant_id)):
        Scan.objects.filter(tenant_id=row.tenant_id).update(completed_at=None)
    b = preview(authenticated_client)
    assert (
        a["coverage"]["state"] != "not_evaluated"
        and b["coverage"]["state"] == "not_evaluated"
    )


def test_latest_scoped_scan_preserves_prior_failure_in_test_and_digest(
    authenticated_client, findings_fixture, scans_fixture
):
    row = findings_fixture[0]
    tenant = row.tenant_id
    assert preview(authenticated_client)["matched"]
    d = timezone.now().replace(hour=12, minute=0, second=0) - timedelta(days=1)
    key = create(authenticated_client)
    with rls_transaction(str(tenant)):
        AlertRule.objects.filter(pk=key).update(updated_at=d - timedelta(hours=2))
        Scan.objects.filter(tenant_id=tenant).update(completed_at=None)
        Scan.objects.filter(pk=row.scan_id).update(completed_at=d)
        Scan.objects.filter(pk=scans_fixture[2].pk).update(
            provider_id=scans_fixture[0].provider_id,
            scanner_args={"checks": ["unrelated_check"]},
            started_at=d + timedelta(minutes=5),
            completed_at=d + timedelta(minutes=6),
            state="completed",
        )
        assert Finding.objects.filter(pk=row.pk, status="FAIL", muted=False).exists()
    assert alerting.on_scan(tenant, row.scan_id) == 1
    assert preview(authenticated_client)["matched"]
    assert alerting.evaluate(tenant, key, day=d.date()) == 1


def test_disabled_and_archive_preserve_notices(pending, authenticated_client):
    tenant, r, n = pending
    assert (
        write(
            authenticated_client, BASE + "/" + str(r.pk), {"enabled": False}, patch=True
        ).status_code
        == 200
    )
    assert len(authenticated_client.get(BOX).json()["data"]) == 1
    assert authenticated_client.delete(BASE + "/" + str(r.pk)).status_code == 204
    assert authenticated_client.get(BOX).json()["data"]
    with rls_transaction(str(tenant)):
        assert AlertEvaluation.objects.filter(rule_id=r.pk).exists()


def test_two_matching_rules_send_two_inbox_notices(
    authenticated_client, findings_fixture
):
    row = findings_fixture[0]
    for name in ("critical team", "production team"):
        create(authenticated_client, name=name)
    with rls_transaction(str(row.tenant_id)):
        Scan.objects.filter(pk=row.scan_id).update(completed_at=timezone.now())
    assert alerting.on_scan(row.tenant_id, row.scan_id) == 2
    assert alerting.on_scan(row.tenant_id, row.scan_id) == 0
    assert len(authenticated_client.get(BOX).json()["data"]) == 2


def test_changing_description_preserves_queued_email(
    pending, authenticated_client, monkeypatch
):
    tenant, r, n = pending
    assert (
        write(
            authenticated_client,
            BASE + "/" + str(r.pk),
            {"description": "Documentation change"},
            patch=True,
        ).status_code
        == 200
    )
    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "ses")
    monkeypatch.setattr(alert_delivery, "verified", lambda *a: True)
    sender = Mock(return_value="test")
    monkeypatch.setattr(alert_delivery, "send", sender)
    alert_delivery.deliver(tenant, n.pk)
    sender.assert_called_once()
    with rls_transaction(str(tenant)):
        n.refresh_from_db()
        assert n.email_status == "accepted"


def test_recipient_current_address_pending(
    pending, authenticated_client, monkeypatch, create_test_user
):
    from allauth.account.models import EmailAddress

    tenant, r, n = pending
    EmailAddress.objects.filter(user=create_test_user).update(verified=False)
    assert not alert_delivery.verified(create_test_user, create_test_user.email)
    targets = authenticated_client.get("/api/v1/alerts/recipients").json()["data"]
    assert any(
        t["attributes"]["status"] == "pending" and t["id"] == str(n.recipient)
        for t in targets
    )
    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "ses")
    sender = Mock()
    monkeypatch.setattr(alert_delivery, "send", sender)
    alert_delivery.deliver(tenant, n.pk)
    sender.assert_not_called()
    with rls_transaction(str(tenant)):
        n.refresh_from_db()
        assert n.email_status == "suppressed"


def test_read_does_not_resolve_or_stop_delivery(pending, authenticated_client):
    tenant, r, n = pending
    assert (
        authenticated_client.post(
            BOX + "/" + str(n.pk) + "/read",
            data="",
            content_type="application/vnd.api+json",
        ).status_code
        == 200
    )
    with rls_transaction(str(tenant)):
        n.refresh_from_db()
        assert n.read_at and n.email_status == "queued"
    assert preview(authenticated_client)["matched"]


def test_notice_has_summary_not_identifiers(pending, authenticated_client):
    n = authenticated_client.get(BOX).json()["data"][0]["attributes"]
    assert set(n["summary"]) == {
        "counts_by_severity",
        "finding_count_total",
        "top_severity",
    }
    assert n["event"].startswith("scan/")
    assert authenticated_client.get(BOX + "/" + str(pending[2].pk) + "/matches").json()[
        "data"
    ]["attributes"]["matches"]
    assert all(
        k not in n
        for k in [
            "check_id",
            "resources",
            "finding_ids",
            "rule_revision",
            "detection_id",
        ]
    )


def test_older_scans_fall_outside_worker_replay(authenticated_client, findings_fixture):
    row = findings_fixture[0]
    tenant = row.tenant_id
    r = create(authenticated_client, trigger="after_scan")
    with rls_transaction(str(tenant)):
        AlertRule.objects.filter(pk=r).update(
            updated_at=timezone.now() - timedelta(hours=60)
        )
        Scan.objects.filter(tenant_id=tenant).update(completed_at=None)
        Scan.objects.filter(pk=row.scan_id).update(
            completed_at=timezone.now() - timedelta(hours=49)
        )
    assert preview(authenticated_client)["matched"]
    assert alert_delivery.reconcile(tenant) == 0
    assert (
        authenticated_client.get(BASE + "/" + r + "/health").json()["data"][
            "attributes"
        ]["missing_count"]
        == 1
    )
    assert not authenticated_client.get(BOX).json()["data"]


def test_same_resource_in_two_scans_is_two_notices(
    authenticated_client, findings_fixture, scans_fixture, resources_fixture
):
    original = findings_fixture[0]
    tenant = original.tenant_id
    create(authenticated_client, trigger="after_scan")
    with rls_transaction(str(tenant)):
        Scan.objects.filter(pk=original.scan_id).update(completed_at=timezone.now())
        Scan.objects.filter(pk=scans_fixture[2].pk).update(
            provider_id=scans_fixture[0].provider_id,
            completed_at=timezone.now(),
            state="completed",
        )
        duplicate = Finding.objects.create(
            scan_id=scans_fixture[2].pk,
            tenant_id=tenant,
            uid=original.uid,
            check_id=original.check_id,
            status=original.status,
            severity=original.severity,
            impact=original.impact,
            check_metadata=original.check_metadata,
            raw_result=original.raw_result,
        )
        duplicate.add_resources([resources_fixture[0]])
    assert alerting.on_scan(tenant, original.scan_id) == 1
    assert alerting.on_scan(tenant, scans_fixture[2].pk) == 1
    assert len(authenticated_client.get(BOX).json()["data"]) == 2


def test_mute_after_match_rechecks_queued_email(
    pending, monkeypatch, authenticated_client
):
    tenant, r, n = pending
    with rls_transaction(str(tenant)):
        Finding.objects.filter(tenant_id=tenant).update(muted=True)
    assert not preview(authenticated_client)["matched"]
    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "ses")
    monkeypatch.setattr(alert_delivery, "verified", lambda *a: True)
    send = Mock(return_value="simulated")
    monkeypatch.setattr(alert_delivery, "send", send)
    alert_delivery.deliver(tenant, n.pk)
    send.assert_not_called()


def test_manage_permission_revoked_leaves_enabled_but_no_evaluation(
    authenticated_client, findings_fixture
):
    from api.models import Role

    row = findings_fixture[0]
    tenant = row.tenant_id
    key = create(authenticated_client)
    with rls_transaction(str(tenant)):
        Scan.objects.filter(pk=row.scan_id).update(completed_at=timezone.now())
        Role.objects.filter(tenant_id=tenant).update(manage_alerts=False)
    assert alerting.on_scan(tenant, row.scan_id) == 0
    with rls_transaction(str(tenant)):
        assert AlertRule.objects.get(pk=key).enabled
        assert not AlertEvaluation.objects.filter(rule_id=key).exists()


def test_new_rule_tests_existing_evidence_but_is_not_retroactive(
    authenticated_client, findings_fixture
):
    row = findings_fixture[0]
    with rls_transaction(str(row.tenant_id)):
        Scan.objects.filter(pk=row.scan_id).update(
            completed_at=timezone.now() - timedelta(hours=1)
        )
    create(authenticated_client)
    assert preview(authenticated_client)["matched"]
    assert alerting.on_scan(row.tenant_id, row.scan_id) == 0
    assert not authenticated_client.get(BOX).json()["data"]
