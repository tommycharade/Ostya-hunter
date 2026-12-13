import json
from unittest.mock import Mock
from uuid import uuid4

import pytest
from api.db_utils import rls_transaction
from api.models import AgentJob, CostConnection
from architecture_evidence import cost_jobs
from botocore.exceptions import ClientError
from django.urls import reverse
from django.utils import timezone

pytestmark = [pytest.mark.django_db, pytest.mark.usefixtures("enabled_agent_policies")]


@pytest.fixture
def connection(scans_fixture, monkeypatch):
    scan, *_ = scans_fixture
    provider = scan.provider
    provider.connected = True
    provider.save(update_fields=["connected"])
    monkeypatch.setenv("OSTYA_COST_ARTIFACT_BUCKET", "synthetic-fixtures")
    monkeypatch.setenv("OSTYA_CLOUD_COST_ANALYST_ENABLED", "true")
    with rls_transaction(str(scan.tenant_id)):
        return CostConnection.objects.create(
            tenant_id=scan.tenant_id,
            provider=provider,
            account=provider.uid,
            enabled=True,
            role_arn=f"arn:aws:iam::{provider.uid}:role/read-billing",
            external_id=str(uuid4()),
        )


def create_request(client, connection, key, *, current=False, **scope):
    window = (
        {"period": "month_to_date"}
        if current
        else {"baseline_month": "2026-10", "comparison_month": "2026-11"}
    )
    return client.post(
        reverse("agent-job-list"),
        data=json.dumps(
            {
                "data": {
                    "type": "agent-jobs",
                    "attributes": {
                        "agent_key": "cloud_cost_analyst",
                        "mode": "account_cost_comparison",
                        "scope": {
                            "connection_id": str(connection.pk),
                            **window,
                            "metric": "UnblendedCost",
                            **scope,
                        },
                    },
                }
            }
        ),
        content_type="application/vnd.api+json",
        HTTP_IDEMPOTENCY_KEY=str(key),
    )


@pytest.fixture(autouse=True)
def freeze_period(monkeypatch):
    from datetime import date

    from architecture_evidence import cost_explorer

    monkeypatch.setattr(
        "api.v1.agent_jobs.comparison_months",
        lambda *months: cost_explorer.comparison_months(
            *months, today=date(2026, 12, 12)
        ),
    )


def test_scope_is_idempotent_and_rejects_authority_overrides(
    connection, authenticated_client
):
    listing = authenticated_client.get(reverse("agent-job-cost-connections"))
    assert listing.status_code == 200
    entry = listing.json()["data"][0]
    assert entry["id"] == str(connection.pk)
    assert set(entry["attributes"]) == {"account", "label"}

    key = uuid4()
    first = create_request(authenticated_client, connection, key)
    assert first.status_code == 202, first.content
    again = create_request(authenticated_client, connection, key)
    assert again.json()["data"]["id"] == first.json()["data"]["id"]
    assert (
        create_request(
            authenticated_client, connection, key, metric="AmortizedCost"
        ).status_code
        == 409
    )
    for field in ("tenant_id", "account", "role_arn", "billing_view", "sql", "prompt"):
        response = create_request(
            authenticated_client, connection, uuid4(), **{field: "override"}
        )
        assert response.status_code == 400, response.content


def test_other_tenant_cannot_select_connection_or_read_report(
    connection,
    authenticated_client,
    authenticated_client_for_tenant_factory,
    create_test_user,
    tenants_fixture,
):
    allowed = create_request(authenticated_client, connection, uuid4())
    assert allowed.status_code == 202
    job_id = allowed.json()["data"]["id"]
    other = authenticated_client_for_tenant_factory(
        create_test_user, tenants_fixture[1]
    )
    assert create_request(other, connection, uuid4()).status_code in (403, 404)
    assert create_request(other, connection, uuid4(), current=True).status_code in (
        403,
        404,
    )
    for route in ("agent-job-detail", "agent-job-artifact"):
        assert other.get(reverse(route, kwargs={"pk": job_id})).status_code in (
            403,
            404,
        )


@pytest.mark.parametrize("cancel", [False, True])
def test_worker_cannot_publish_after_cancellation(
    connection,
    authenticated_client,
    monkeypatch,
    cancel,
):
    response = create_request(authenticated_client, connection, uuid4())
    assert response.status_code == 202, response.content
    job_id = response.json()["data"]["id"]
    now = timezone.now()
    report = {"currency": "USD", "query_count": 4}
    storage = Mock()
    storage.put.return_value = "version"

    def compare(*_args, **_kwargs):
        if cancel:
            cancellation = authenticated_client.post(
                reverse("agent-job-cancel", kwargs={"pk": job_id})
            )
            assert cancellation.status_code == 200
        return report

    monkeypatch.setattr(cost_jobs, "compare_costs", compare)
    monkeypatch.setattr(cost_jobs, "billing_client", Mock())
    monkeypatch.setattr(
        cost_jobs,
        "explain_costs",
        Mock(return_value={"status": "deterministic", "slots": []}),
    )
    monkeypatch.setattr(cost_jobs, "CostStorage", lambda: storage)
    cost_jobs.reconcile_cost_job(str(connection.tenant_id), job_id)
    with rls_transaction(str(connection.tenant_id)):
        job = AgentJob.objects.get(pk=job_id)
    assert job.updated_at >= now
    if cancel:
        assert job.state == AgentJob.State.CANCELLED
        assert job.result is None
        storage.put.assert_not_called()
    else:
        assert job.state == AgentJob.State.SUCCEEDED
        assert job.report_version == "version"
        assert job.report_digest
        assert job.result["currency"] == "USD"


def test_revoked_binding_is_rejected_at_execution(
    connection, authenticated_client, monkeypatch
):
    response = create_request(authenticated_client, connection, uuid4())
    assert response.status_code == 202, response.content
    job_id = response.json()["data"]["id"]
    with rls_transaction(str(connection.tenant_id)):
        CostConnection.objects.filter(pk=connection.pk).update(enabled=False)
    client = Mock()
    monkeypatch.setattr(cost_jobs, "billing_client", client)
    cost_jobs.reconcile_cost_job(str(connection.tenant_id), job_id)
    assert (
        authenticated_client.get(
            reverse("agent-job-detail", kwargs={"pk": job_id})
        ).status_code
        == 404
    )
    with rls_transaction(str(connection.tenant_id)):
        job = AgentJob.objects.get(pk=job_id)
    assert job.failure_code == "cost-scope-revoked"
    client.assert_not_called()


def test_billing_denial_does_not_publish_a_report(
    connection, authenticated_client, monkeypatch
):
    response = create_request(authenticated_client, connection, uuid4())
    assert response.status_code == 202
    job_id = response.json()["data"]["id"]
    denied = ClientError(
        {"Error": {"Code": "AccessDeniedException"}}, "GetCostAndUsage"
    )
    client = Mock()
    client.get_cost_and_usage.side_effect = denied
    monkeypatch.setattr(cost_jobs, "billing_client", lambda _: client)
    storage = Mock()
    monkeypatch.setattr(cost_jobs, "CostStorage", storage)
    cost_jobs.reconcile_cost_job(str(connection.tenant_id), job_id)
    result = authenticated_client.get(
        reverse("agent-job-detail", kwargs={"pk": job_id})
    )
    attributes = result.json()["data"]["attributes"]
    assert attributes["state"] == "needs_input"
    assert attributes["failure_code"] == "cost-access-denied"
    assert attributes["result"] is None
    storage.assert_not_called()


def test_month_to_date_only_accepts_server_managed_window(
    connection, authenticated_client
):
    from datetime import UTC, datetime

    for invalid in (
        {"period": "future"},
        {"baseline_month": "2026-10"},
        {"account": "other"},
    ):
        assert (
            create_request(
                authenticated_client, connection, uuid4(), current=True, **invalid
            ).status_code
            == 400
        )
    key = uuid4()
    response = create_request(authenticated_client, connection, key, current=True)
    assert response.status_code == 202, response.content
    with rls_transaction(str(connection.tenant_id)):
        job = AgentJob.objects.get(pk=response.json()["data"]["id"])
        assert job.projection["period"] == "month_to_date"
        assert (
            job.projection["periods"][1]["Start"]
            == datetime.now(UTC).date().replace(day=1).isoformat()
        )
    assert create_request(authenticated_client, connection, key).status_code == 409
