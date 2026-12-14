"""Milestone 1. The tests use restricted tenant contexts and never call email or AWS."""

from datetime import timedelta
from uuid import uuid4

import pytest
from api import alert_delivery, alerting
from api.db_utils import rls_transaction
from api.models import (
    AlertEvaluation,
    AlertNotice,
    AlertRule,
    Finding,
    Membership,
    Role,
    Scan,
    User,
    UserRoleRelationship,
)
from api.tests.test_alerts import BASE, BOX, COND, create, write
from django.utils import timezone

pytestmark = pytest.mark.django_db


def attrs(response, expected=200):
    assert response.status_code == expected, response.content[:280]
    return response.json()["data"]["attributes"]


def seed(client, fields):
    return write(client, BASE + "/seed", {"filter_bag": fields}, "alert-rule-seedings")


def preview(client, condition=COND):
    return attrs(
        write(
            client, BASE + "/preview", {"condition": condition}, "alert-rule-previews"
        )
    )


def submit(client, condition, **kwargs):
    return write(
        client,
        BASE,
        dict(name="From Findings", condition=condition, trigger="both", **kwargs),
    )


def test_review_proof_is_required_and_bound_to_effective_filters(authenticated_client):
    client = authenticated_client
    result = attrs(
        seed(
            client,
            {
                "filter[status__in]": "PASS",
                "filter[scan__in]": "old",
                "filter[severity__in]": ["critical", "critical"],
                "filter[tag]": "private",
                "filter[muted]": "false",
            },
        )
    )
    condition = result["condition"]
    assert condition["filter"] == COND["filter"]
    assert {x["field"] for x in result["omissions"]} == {
        "status__in",
        "scan__in",
        "tag",
    }
    assert "private" not in str(result)
    assert submit(client, condition).status_code == 400
    assert (
        submit(
            client,
            {**condition, "filter": {"severity": ["medium"]}},
            acknowledge_omissions=True,
        ).status_code
        == 400
    )
    assert (
        submit(
            client, {**condition, "review_token": "forged"}, acknowledge_omissions=True
        ).status_code
        == 400
    )
    assert submit(client, COND, acknowledge_omissions=True).status_code == 400
    assert (
        attrs(submit(client, condition, acknowledge_omissions=True), 201)["condition"]
        == COND
    )


def test_empty_or_out_of_scope_seed_cannot_widen(authenticated_client):
    for fields in (
        {"filter[tag]": "prod"},
        {"filter[provider_id__in]": str(uuid4())},
        {"filter[severity__in]": []},
        {"filter[finding_group_id]": "g"},
    ):
        assert seed(authenticated_client, fields).status_code == 400


def test_coverage_no_results_and_partial_pass(authenticated_client, findings_fixture):
    row = findings_fixture[0]
    with rls_transaction(str(row.tenant_id)):
        Scan.objects.filter(tenant_id=row.tenant_id).update(completed_at=None)
        assert preview(authenticated_client)["coverage"]["state"] == "not_evaluated"
        Scan.objects.filter(pk=row.scan_id).update(
            completed_at=timezone.now(), state="completed"
        )
        Finding.objects.filter(tenant_id=row.tenant_id).update(status="PASS")
        assert preview(authenticated_client)["coverage"]["state"] == "partial"
        cond = {
            **COND,
            "filter": {**COND["filter"], "provider_id": [str(row.scan.provider_id)]},
        }
        p = preview(authenticated_client, cond)
        assert p["coverage"]["state"] == "evaluated" and not p["matched"]
        Finding.objects.filter(pk=row.pk).update(
            status="MANUAL", status_extended="AccessDenied"
        )
        assert preview(authenticated_client, cond)["coverage"]["state"] == "partial"
        Scan.objects.filter(pk=row.scan_id).update(state="failed")
        assert (
            preview(authenticated_client, cond)["coverage"]["state"] == "not_evaluated"
        )


def test_narrow_scan_retains_unrelated_failure_and_later_pass_supersedes_it(
    authenticated_client, findings_fixture, scans_fixture
):
    row = findings_fixture[0]
    tenant = row.tenant_id
    now = timezone.now().replace(hour=9, minute=0) - timedelta(days=1)
    key = create(authenticated_client)
    with rls_transaction(str(tenant)):
        AlertRule.objects.filter(pk=key).update(updated_at=now - timedelta(hours=1))
        Scan.objects.filter(tenant_id=tenant).update(completed_at=None)
        Scan.objects.filter(pk=row.scan_id).update(completed_at=now)
        later = scans_fixture[-1]
        Scan.objects.filter(pk=later.pk).update(
            provider_id=row.scan.provider_id,
            scanner_args={"checks": ["unrelated"]},
            state="completed",
            completed_at=now + timedelta(minutes=4),
        )
        assert preview(authenticated_client)["matched"]
        assert alerting.evaluate(tenant, key, day=now.date()) == 1
        assert alerting.evaluate(tenant, key, scan_id=later.pk) == 0
        Scan.objects.filter(pk=later.pk).update(scanner_args={"checks": [row.check_id]})
        Finding.objects.create(
            tenant_id=tenant,
            scan=later,
            uid=row.uid,
            check_id=row.check_id,
            status="PASS",
            severity=row.severity,
            impact=row.impact,
            check_metadata=row.check_metadata,
            raw_result={},
        )
        assert not preview(authenticated_client)["matched"]


def test_missed_scan_and_bounded_recovery(authenticated_client, findings_fixture):
    c = authenticated_client
    row = findings_fixture[0]
    key = create(c, trigger="after_scan")
    url = f"{BASE}/{key}"
    now = timezone.now()
    with rls_transaction(str(row.tenant_id)):
        AlertRule.objects.filter(pk=key).update(updated_at=now - timedelta(days=6))
        Scan.objects.filter(tenant_id=row.tenant_id).update(completed_at=None)
        Scan.objects.filter(pk=row.scan_id).update(
            completed_at=now - timedelta(hours=49)
        )
    assert alert_delivery.reconcile(row.tenant_id) == 0
    health = attrs(c.get(url + "/health"))
    assert health["missing_count"] == 1

    def recover(hours, version):
        return write(
            c,
            url + "/backfill",
            {
                "start": (now - timedelta(hours=hours)).isoformat(),
                "end": (now - timedelta(hours=48)).isoformat(),
                "version": version,
            },
            "alert-backfills",
        )

    assert recover(52, "stale").status_code == 400
    assert recover(888, health["version"]).status_code == 400
    assert attrs(recover(52, health["version"]))["created"] == 1
    assert attrs(recover(52, health["version"]))["created"] == 0
    assert attrs(c.get(url + "/health"))["missing_count"] == 0
    with rls_transaction(str(row.tenant_id)):
        assert AlertEvaluation.objects.get(rule_id=key).recovered_by is not None
        assert AlertNotice.objects.filter(tenant_id=row.tenant_id).count() == 1


def test_worker_failure_reported_and_recovers(
    authenticated_client, findings_fixture, monkeypatch
):
    c = authenticated_client
    row = findings_fixture[0]
    key = create(c, trigger="after_scan")
    with rls_transaction(str(row.tenant_id)):
        Scan.objects.filter(pk=row.scan_id).update(completed_at=timezone.now())

    def broken(*args, **kwargs):
        raise RuntimeError("private")

    with monkeypatch.context() as mp:
        mp.setattr(alerting, "evaluate", broken)
        with pytest.raises(RuntimeError):
            alert_delivery.reconcile(row.tenant_id)
    url = f"{BASE}/{key}/health"
    h = attrs(c.get(url))
    assert h["state"] == "worker_error" and "private" not in str(h)
    assert alert_delivery.reconcile(row.tenant_id) == 1
    assert attrs(c.get(url))["state"] == "matched"


@pytest.fixture
def transfer(pending, authenticated_client, create_test_user):
    tenant, rule, n = pending
    with rls_transaction(str(tenant)):
        team = Role.objects.get(tenant_id=tenant, users=create_test_user)
        backup = User.objects.create_user(name="Backup", email="backup-m1@example.org")
        Membership.objects.create(user=backup, tenant_id=tenant)
        UserRoleRelationship.objects.create(user=backup, tenant_id=tenant, role=team)
    return (
        tenant,
        rule,
        n,
        backup,
        {
            "team_id": str(team.pk),
            "backup_id": str(backup.pk),
            "provider_scope": n.providers,
            "version": rule.updated_at.isoformat(),
        },
    )


def test_transfer_rejects_stale_missing_foreign_and_broader(
    authenticated_client, transfer
):
    c = authenticated_client
    tenant, r, n, b, data = transfer
    url = f"{BASE}/{r.pk}"
    for bad in (
        {"team_id": str(uuid4())},
        {"backup_id": str(uuid4())},
        {"provider_scope": []},
        {"backup_id": None},
        {"provider_scope": [str(uuid4())]},
    ):
        response = write(c, url, {**data, **bad}, patch=True)
        assert response.status_code == 400
    saved = attrs(write(c, url, data, patch=True))
    assert saved["team_id"] == data["team_id"]
    response = write(c, url, data, patch=True)
    assert response.status_code == 400
    response = write(
        c, url, {"backup_id": None, "version": saved["updated_at"]}, patch=True
    )
    assert response.status_code == 400
    assert attrs(c.get(url + "/health"))["revisions"][-1]["team_id"] == data["team_id"]
    with rls_transaction(str(tenant)):
        Membership.objects.filter(tenant_id=tenant, user=b).delete()
    assert attrs(c.get(url + "/health"))["state"] == "degraded"


def test_creator_departure_keeps_team_rule_running(
    transfer, authenticated_client, findings_fixture, monkeypatch
):
    tenant, r, n, b, data = transfer
    url = f"{BASE}/{r.pk}"
    attrs(write(authenticated_client, url, data, patch=True))
    monkeypatch.setenv("OSTYA_ALERT_EMAIL_MODE", "simulator")
    monkeypatch.setattr(alert_delivery, "send", lambda *a: pytest.fail("old recipient"))
    alert_delivery.deliver(tenant, n.pk)
    with rls_transaction(str(tenant)):
        n.refresh_from_db()
        assert n.email_status == "suppressed"
        Membership.objects.filter(user_id=r.author, tenant_id=tenant).delete()
        day = (timezone.now() - timedelta(days=1)).date()
        AlertRule.objects.filter(pk=r.pk).update(
            trigger="both", policy_changed_at=timezone.now() - timedelta(days=2)
        )
        Scan.objects.filter(pk=findings_fixture[0].scan_id).update(
            completed_at=timezone.now() - timedelta(days=1)
        )
        assert alerting.evaluate(tenant, r.pk, day=day) == 1
        assert AlertNotice.objects.filter(tenant_id=tenant, recipient=b.pk).count() == 1


def test_archive_preserves_scoped_match_links_and_expiry(
    pending, authenticated_client, findings_fixture
):
    c = authenticated_client
    tenant, rule, n = pending
    url = f"{BOX}/{n.pk}/matches"
    row, other = findings_fixture
    response = c.delete(f"{BASE}/{rule.pk}")
    assert response.status_code == 204
    assert c.get(f"{BASE}/{rule.pk}").status_code == 404
    with rls_transaction(str(tenant)):
        Finding.objects.filter(pk=row.pk).update(muted=True)
        Finding.objects.filter(pk=other.pk).update(muted=False, severity="critical")
        assert AlertRule.objects.get(pk=rule.pk).archived_at
    page = attrs(c.get(url))
    assert [r["id"] for r in page["matches"]] == [str(row.pk)]
    assert page["matches"][0]["muted"]
    assert page["snapshot"]["condition"] == COND
    assert page["archived"] and page["pages"] == 1
    assert attrs(c.get(url + "?page[number]=2"))["matches"] == []
    with rls_transaction(str(tenant)):
        Finding.objects.filter(pk=row.pk).delete()
    assert attrs(c.get(url))["availability"] == "incomplete"
    assert c.get(f"{BOX}/{uuid4()}/matches").status_code == 404


def test_coverage_requires_each_requested_region_per_provider(
    authenticated_client, findings_fixture
):
    row = findings_fixture[0]
    with rls_transaction(str(row.tenant_id)):
        Finding.objects.filter(tenant_id=row.tenant_id).update(
            resource_regions=["eu-west-2"]
        )
        cond = {
            **COND,
            "filter": {
                "provider_id": [str(row.scan.provider_id)],
                "resource_regions": ["eu-west-2", "global"],
                "severity": ["high"],
            },
        }
        result = preview(authenticated_client, cond)
        assert result["coverage"]["state"] == "partial"
        assert not result["matched"]
        Finding.objects.filter(pk=row.pk).update(
            resource_regions=["global", "eu-west-2"]
        )
        assert preview(authenticated_client, cond)["coverage"]["state"] == "evaluated"


def test_coverage_keeps_unresolved_failure_on_denied_scoped_observation(
    authenticated_client, findings_fixture, scans_fixture
):
    row = findings_fixture[0]
    scoped = scans_fixture[2]
    with rls_transaction(str(row.tenant_id)):
        Scan.objects.filter(pk=scoped.pk).update(
            provider_id=row.scan.provider_id,
            scanner_args={"checks": [row.check_id]},
            state="completed",
            completed_at=timezone.now() + timedelta(minutes=1),
        )
        Finding.objects.create(
            tenant_id=row.tenant_id,
            scan=scoped,
            uid=row.uid,
            check_id=row.check_id,
            status="MANUAL",
            severity=row.severity,
            impact=row.impact,
            check_metadata=row.check_metadata,
            raw_result={},
            status_extended="AccessDenied",
        )
    result = preview(authenticated_client)
    assert result["matched"]
    assert result["coverage"]["state"] == "partial"


def test_digest_and_read_receipt_keep_exact_paginated_inbox_matches(
    authenticated_client, findings_fixture
):
    c = authenticated_client
    row = findings_fixture[0]
    tenant = row.tenant_id
    day = timezone.now() - timedelta(days=1)
    key = create(c, trigger="daily")
    with rls_transaction(str(tenant)):
        AlertRule.objects.filter(pk=key).update(updated_at=day - timedelta(minutes=2))
        Scan.objects.filter(pk=row.scan_id).update(completed_at=day)
        for i in range(21):
            Finding.objects.create(
                tenant_id=tenant,
                scan=row.scan,
                uid="n" + str(i),
                check_id=row.check_id,
                status="FAIL",
                severity="critical",
                impact=row.impact,
                check_metadata=row.check_metadata,
                raw_result={},
            )
    assert alerting.evaluate(tenant, key, day=day.date()) == 1
    notice = c.get(BOX).json()["data"][0]
    url = f"{BOX}/{notice['id']}"
    for _ in range(2):
        assert (
            c.post(
                url + "/read", data="", content_type="application/vnd.api+json"
            ).status_code
            == 200
        )
    pages = [attrs(c.get(url + f"/matches?page[number]={i}")) for i in (1, 2)]
    assert [len(p["matches"]) for p in pages] == [20, 2]
    assert len({f["id"] for p in pages for f in p["matches"]}) == 22
    assert all(
        str(findings_fixture[1].id) != f["id"] for p in pages for f in p["matches"]
    )
    with rls_transaction(str(tenant)):
        Role.objects.filter(tenant_id=tenant).update(unlimited_visibility=False)
    assert c.get(url + "/matches").status_code == 404


def test_two_manager_edits_cannot_overwrite_newer_rule(transfer, authenticated_client):
    tenant, rule, _, _, assignment = transfer
    c = authenticated_client
    url = f"{BASE}/{rule.pk}"
    result = attrs(write(c, url, assignment, patch=True))
    version = result["updated_at"]
    attrs(write(c, url, {"version": version, "name": "Approved"}, patch=True))
    response = write(c, url, {"version": version, "name": "Outdated"}, patch=True)
    assert response.status_code == 400
    response = c.delete(url, HTTP_IF_MATCH=version)
    assert response.status_code == 400
    assert attrs(c.get(url))["name"] == "Approved"
    with rls_transaction(str(tenant)):
        assert AlertRule.objects.filter(
            tenant_id=tenant, pk=rule.pk, archived_at__isnull=True
        ).exists()


def test_rule_cannot_recover_outside_its_provider_ceiling(
    authenticated_client, scans_fixture
):
    c = authenticated_client
    row, other, _ = scans_fixture
    tenant = row.tenant_id
    key = create(
        c,
        trigger="after_scan",
        condition={**COND, "filter": {"provider_id": [str(row.provider_id)]}},
    )
    with rls_transaction(str(tenant)):
        AlertRule.objects.filter(pk=key).update(
            updated_at=timezone.now() - timedelta(days=5)
        )
        Scan.objects.filter(pk=other.pk).update(
            completed_at=timezone.now() - timedelta(days=3)
        )
    assert attrs(c.get(f"{BASE}/{key}/health"))["missing_count"] == 0


def test_legacy_evidence_hidden_and_rule_version_omissions(
    authenticated_client, pending
):
    tenant, _, notice = pending
    with rls_transaction(str(tenant)):
        AlertNotice.objects.filter(pk=notice.pk).update(delivery_finding_ids=None)
    data = attrs(authenticated_client.get(f"{BOX}/{notice.pk}/matches"))
    assert data["availability"] == "legacy" and not data["matches"]
