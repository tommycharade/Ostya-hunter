"""Synthetic tenants only. No requests to an external provider."""

import json
from unittest.mock import Mock
from uuid import uuid4

import pytest
from api.db_utils import rls_transaction
from api.models import AgentJob, Role
from api.tests import test_cost_agent_jobs as costs
from django.urls import reverse

pytestmark = pytest.mark.django_db
connection = costs.connection
freeze_period = costs.freeze_period
create_request = costs.create_request

COST = "cloud_cost_analyst"
THREAT = "architecture_threat_modeller"
PATCH = "remediation_engineer"


def configure(
    client, role, *, key=COST, budget=3, enabled=True, download=True, **extra
):
    attrs = {
        "agent_key": key,
        "enabled": enabled,
        "monthly_limit": budget,
        "read_roles": [str(role.pk)],
        "run_roles": [str(role.pk)],
        "download_roles": [str(role.pk)] if download else [],
        **extra,
    }
    return client.post(
        reverse("agent-job-policy"),
        data=json.dumps({"data": {"type": "agent-jobs", "attributes": attrs}}),
        content_type="application/vnd.api+json",
    )


def test_signup_defaults_closed_and_only_local_roles(
    connection, authenticated_client, tenants_fixture
):
    assert create_request(authenticated_client, connection, uuid4()).status_code == 403
    foreign = Role.objects.get(tenant_id=tenants_fixture[1].pk)
    assert configure(authenticated_client, foreign).status_code == 400
    role = Role.objects.get(tenant_id=connection.tenant_id)
    assert (
        configure(
            authenticated_client, role, tenant_id=str(tenants_fixture[1].pk)
        ).status_code
        == 400
    )
    assert configure(authenticated_client, role).status_code == 200
    assert create_request(authenticated_client, connection, uuid4()).status_code == 202
    role.manage_account = False
    role.save()
    assert configure(authenticated_client, role).status_code == 403


def test_budget_counts_once_and_audit_safe(connection, authenticated_client):
    role = Role.objects.get(tenant_id=connection.tenant_id)
    assert configure(authenticated_client, role, budget=1).status_code == 200
    key = uuid4()
    for _ in range(2):
        posted = create_request(authenticated_client, connection, key)
        assert posted.status_code == 202
    job_id = posted.json()["data"]["id"]
    assert (
        authenticated_client.post(
            reverse("agent-job-cancel", kwargs={"pk": job_id})
        ).status_code
        == 200
    )
    assert create_request(authenticated_client, connection, uuid4()).status_code == 429
    log = authenticated_client.get(reverse("agent-job-audit"))
    assert log.status_code == 200
    events = [row["attributes"]["event"] for row in log.json()["data"]]
    assert (
        events.count("admitted") == 1
        and "cancel" in events
        and "budget_denied" in events
    )
    assert connection.external_id.encode() not in log.content
    assert connection.account.encode() not in log.content


def test_revocation_blocks_queued_worker(connection, authenticated_client, monkeypatch):
    from architecture_evidence import cost_jobs

    role = Role.objects.get(tenant_id=connection.tenant_id)
    configure(authenticated_client, role)
    job_id = create_request(authenticated_client, connection, uuid4()).json()["data"][
        "id"
    ]
    assert configure(authenticated_client, role, enabled=False).status_code == 200
    spy = Mock()
    monkeypatch.setattr(cost_jobs, "billing_client", spy)
    cost_jobs.reconcile_cost_job(str(connection.tenant_id), job_id)
    spy.assert_not_called()
    assert (
        authenticated_client.get(
            reverse("agent-job-detail", kwargs={"pk": job_id})
        ).status_code
        == 404
    )
    with rls_transaction(str(connection.tenant_id)):
        assert AgentJob.objects.get(pk=job_id).result is None


@pytest.mark.parametrize(
    "kind",
    ["correct", "foreign", "unsafe", "missing", "service_error", "wrong_account"],
)
def test_scan_trust_anchored_to_provider(connection, monkeypatch, kind):
    from api import scan_trust
    from botocore.exceptions import ClientError
    from rest_framework.exceptions import ValidationError

    provider = connection.provider
    cred = {
        "role_arn": f"arn:aws:iam::{provider.uid}:role/scan",
        "external_id": str(provider.tenant_id),
    }
    denied = ClientError({"Error": {"Code": "AccessDenied"}}, "AssumeRole")
    sts = Mock()
    monkeypatch.setattr(scan_trust.boto3, "client", lambda *a, **kw: sts)
    sts.assume_role.side_effect = [denied, denied]
    if kind == "foreign":
        cred["external_id"] = str(uuid4())
    if kind == "unsafe":
        sts.assume_role.side_effect = [denied, {}]
    if kind == "missing":
        sts.assume_role.side_effect = [{}]
    if kind == "service_error":
        sts.assume_role.side_effect = [
            ClientError({"Error": {"Code": "Throttling"}}, "AssumeRole")
        ]
    if kind == "wrong_account":
        cred["role_arn"] = "arn:aws:iam::999999999999:role/scan"
    if kind == "correct":
        assert scan_trust.verified_role(provider, cred) == cred
        calls = sts.assume_role.call_args_list
        assert "ExternalId" not in calls[0].kwargs
        assert calls[1].kwargs["ExternalId"] != str(provider.tenant_id)
    else:
        with pytest.raises(ValidationError):
            scan_trust.verified_role(provider, cred)
        if kind in ("foreign", "wrong_account"):
            sts.assume_role.assert_not_called()


@pytest.mark.parametrize("family", ["cost", "remediation", "jobs"])
def test_session_scope_is_one_attempt(connection, family):
    from types import SimpleNamespace

    from architecture_evidence.agent_storage import session_policy

    job = SimpleNamespace(
        pk=uuid4(), tenant_id=connection.tenant_id, attempt_id=uuid4()
    )
    statements = json.loads(session_policy("test-reports", family, job))["Statement"]
    allowed = [
        r
        for r in statements
        if any(a.startswith("s3:") for a in r["Action"]) and r["Effect"] == "Allow"
    ]
    expected = (
        f"arn:aws:s3:::test-reports/{family}/{job.tenant_id}/{job.pk}/{job.attempt_id}/"
    )
    assert allowed[0]["Resource"].startswith(expected)
    assert "s3:DeleteObject" not in allowed[0]["Action"]
    if family == "cost":
        assert allowed[0]["Resource"] == expected + "report.json"
    job.attempt_id = "*"
    with pytest.raises(ValueError):
        session_policy("test-reports", family, job)


@pytest.mark.parametrize("key", [THREAT, COST, PATCH])
def test_two_organisations_completed_results_and_downloads(
    key,
    tenants_fixture,
    create_test_user,
    authenticated_client_for_tenant_factory,
    enabled_agent_policies,
    monkeypatch,
):
    from datetime import timedelta
    from hashlib import sha256

    from api.models import (
        AgentSource,
        ArchitectureDesign,
        ArchitectureDesignRevision,
        CostConnection,
        Provider,
    )
    from architecture_evidence import agent_access as access
    from architecture_evidence.contract import canonical_bytes
    from architecture_evidence.remediation_transport import encode_json
    from django.utils import timezone

    monkeypatch.setenv("OSTYA_REMEDIATION_ENABLED", "true")
    same_request = uuid4()
    rows = []
    for index, tenant in enumerate(tenants_fixture[:2]):
        client = authenticated_client_for_tenant_factory(create_test_user, tenant)
        with rls_transaction(str(tenant.pk)):
            role = Role.objects.get(tenant=tenant)
            provider = Provider.objects.create(
                tenant=tenant,
                provider="aws",
                uid=f"00000000000{index}",
                alias="Orders",
                connected=True,
            )
            refs = {}
            if key == COST:
                link = CostConnection.objects.create(
                    tenant=tenant,
                    provider=provider,
                    account=provider.uid,
                    enabled=True,
                    role_arn="synthetic",
                    external_id=str(uuid4()),
                )
                fields = {"cost_connection": link}
            else:
                design = ArchitectureDesign.objects.create(
                    tenant=tenant,
                    provider=provider,
                    source_scan_id=uuid4(),
                    source_snapshot_id=uuid4(),
                    source_view_id=uuid4(),
                    source_digest="a" * 64,
                    creation_key="orders",
                )
                revision = ArchitectureDesignRevision.objects.create(
                    tenant=tenant,
                    design=design,
                    author_id=create_test_user.pk,
                    number=1,
                    payload={},
                    digest="b" * 64,
                )
                fields = {"revision": revision}
                if key == PATCH:
                    source = AgentSource.objects.create(
                        tenant=tenant,
                        provider=provider,
                        finding_id=uuid4(),
                        installation_id=index + 1,
                        repository_id=index + 1,
                        read_roles=[str(role.pk)],
                        binding={"scope": {"repository": f"org{index}/orders"}},
                    )
                    refs = {"binding_id": str(source.pk)}
            now = timezone.now()
            report = {"marker": f"customer-{index}"}
            body = (encode_json if key == PATCH else canonical_bytes)(report)
            job = AgentJob.objects.create(
                tenant=tenant,
                agent_key=key,
                author_id=create_test_user.pk,
                idempotency_key=same_request,
                source_refs=refs,
                deadline_at=now + timedelta(minutes=10),
                next_reconcile_at=now,
                result=report,
                state="succeeded",
                report_digest=sha256(body).hexdigest(),
                report_version="v1",
                **fields,
            )
            rows.append((tenant, client, job, body, role))
    for (tenant, client, job, body, role), (_, _, foreign, foreign_body, _) in (
        rows,
        rows[::-1],
    ):
        listing = client.get(reverse("agent-job-list"))
        assert listing.status_code == 200
        assert [entry["id"] for entry in listing.json()["data"]] == [str(job.pk)]
        for item in ("detail", "artifact", "cancel"):
            url = reverse("agent-job-" + item, kwargs={"pk": foreign.pk})
            response = (client.post if item == "cancel" else client.get)(url)
            assert response.status_code in (403, 404)
            assert foreign_body not in response.content
        url = reverse("agent-job-artifact", kwargs={"pk": job.pk})
        response = client.get(url)
        assert response.status_code == 200 and response.content == body
        assert "no-store" in response["Cache-Control"] and "Location" not in response
        assert configure(client, role, key=key, download=False).status_code == 200
        assert client.get(url).status_code == 403
        assert configure(client, role, key=key).status_code == 200
        AgentJob.objects.filter(pk=job.pk).update(result={"marker": "changed"})
        assert client.get(url).status_code == 404
        if key == PATCH:
            AgentSource.objects.filter(tenant=tenant).update(enabled=False)
            assert (
                client.get(
                    reverse("agent-job-detail", kwargs={"pk": job.pk})
                ).status_code
                == 404
            )
        assert access.usage(tenant.pk, key) == 0


def test_aws_trust_must_reject_missing_external_id(connection, monkeypatch):
    from architecture_evidence import billing_onboarding
    from botocore.exceptions import ClientError

    call = Mock(
        side_effect=[
            ClientError({"Error": {"Code": "AccessDenied"}}, "AssumeRole"),
            Mock(),
        ]
    )
    monkeypatch.setattr(billing_onboarding, "billing_client", call)
    assert billing_onboarding._probe(connection) == "unsafe-trust"
    assert call.call_args_list[1].kwargs == {"omit_external_id": True}


def test_source_uses_only_registered_installation(connection, monkeypatch):
    from types import SimpleNamespace

    from architecture_evidence import repository_access as repositories
    from architecture_evidence.remediation_scope import RemediationScopeError

    source = SimpleNamespace(
        installation_id=11,
        repository_id=33,
        tenant_id=connection.tenant_id,
        binding={
            "scope": {
                "repository": "one/orders",
                "base_commit": "a" * 40,
                "template_path": "infra/orders.json",
            },
            "source_ref": "refs/heads/main",
        },
    )
    monkeypatch.setattr(repositories, "app_jwt", lambda: "signed")
    api = Mock(
        side_effect=[
            {
                "token": "ephemeral",
                "permissions": {"contents": "read", "metadata": "read"},
                "repositories": [{"id": 33, "full_name": "one/orders"}],
            },
            {"object": {"sha": "a" * 40}},
            {"type": "file", "encoding": "base64", "content": "e30="},
        ]
    )
    monkeypatch.setattr(repositories, "github", api)
    assert repositories.snapshot(source) == "{}"
    assert api.call_args_list[0].args[2] == {
        "repository_ids": [33],
        "permissions": {"contents": "read"},
    }
    assert api.call_args_list[2].args[0].endswith("ref=" + "a" * 40)
    for mismatch in [
        {"id": 22, "full_name": "one/orders"},
        {"id": 33, "full_name": "two/orders"},
    ]:
        api.side_effect = [
            {
                "token": "t",
                "permissions": {"contents": "read"},
                "repositories": [mismatch],
            }
        ]
        with pytest.raises(RemediationScopeError):
            repositories.snapshot(source)
    source.binding["scope"]["template_path"] = "../other"
    with pytest.raises(RemediationScopeError):
        repositories.snapshot(source)


def test_freeze_cancels_only_customer_and_purge_waits(
    connection, authenticated_client, tenants_fixture, enabled_agent_policies
):
    from datetime import timedelta

    from api.models import AgentPolicy, CostConnection
    from architecture_evidence import agent_lifecycle as life
    from django.utils import timezone

    tenant = connection.tenant_id
    response = create_request(authenticated_client, connection, uuid4())
    job = response.json()["data"]["id"]
    assert not life.deletion_ready(tenant)
    life.freeze(tenant)
    life.freeze(tenant)
    connection.refresh_from_db()
    assert not connection.enabled and not connection.external_id
    assert AgentJob.objects.get(pk=job).state == "cancelled"
    assert AgentPolicy.objects.get(tenant=tenants_fixture[1]).lifecycle == "active"
    assert create_request(authenticated_client, connection, uuid4()).status_code == 403
    with pytest.raises(life.PendingCleanup):
        life.purge(tenant, lambda family, tenant: None)
    AgentPolicy.objects.filter(tenant_id=tenant).update(
        frozen_at=timezone.now() - timedelta(hours=2)
    )
    cleanup = Mock(side_effect=life.PendingCleanup)
    with pytest.raises(life.PendingCleanup):
        life.purge(tenant, cleanup)
    assert not life.deletion_ready(tenant)
    assert AgentJob.objects.filter(pk=job).exists()
    done = Mock()
    life.purge(tenant, done)
    assert {row.args[0] for row in done.call_args_list} == {
        "jobs",
        "remediation",
        "cost",
    }
    assert all(row.args[1] == tenant for row in done.call_args_list)
    assert life.deletion_ready(tenant)
    assert not AgentJob.objects.filter(pk=job).exists()
    assert not CostConnection.objects.filter(tenant_id=tenant).exists()


def test_version_purge_refuses_unexpected_key_and_partial_delete():
    from architecture_evidence import agent_lifecycle as life

    tenant = uuid4()
    prefix = f"jobs/{tenant}/"
    s3 = Mock()
    delete = {"Key": prefix + "job/control", "VersionId": "marker"}
    item = {"Key": prefix + "job/input", "VersionId": "v1"}
    s3.list_object_versions.side_effect = [
        {"Versions": [item], "DeleteMarkers": [delete]},
        {},
    ]
    s3.delete_objects.return_value = {}
    life.erase_versions(s3, "reports", "jobs", tenant)
    assert s3.delete_objects.call_args.kwargs["Delete"]["Objects"] == [item, delete]
    s3.reset_mock()
    s3.list_object_versions.side_effect = [
        {"Versions": [{**item, "Key": "jobs/foreign/key"}]}
    ]
    with pytest.raises(life.PendingCleanup):
        life.erase_versions(s3, "reports", "jobs", tenant)
    s3.delete_objects.assert_not_called()
    s3.list_object_versions.side_effect = [{"Versions": [item]}]
    s3.delete_objects.return_value = {"Errors": [{"Code": "AccessDenied"}]}
    with pytest.raises(life.PendingCleanup):
        life.erase_versions(s3, "reports", "jobs", tenant)


def test_restricted_postgres_role_cannot_cross_customer(
    tenants_fixture, enabled_agent_policies
):
    from api.models import AgentEvent, AgentPolicy
    from django.db import DatabaseError, connection, transaction

    tenant, foreign = tenants_fixture[:2]
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL ROLE test")
        try:
            cursor.execute(
                "SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user"
            )
            assert cursor.fetchone() == (False, False)
            for table in (
                "agent_events",
                "agent_jobs",
                "cost_connections",
                "agent_sources",
                "agent_policies",
            ):
                cursor.execute("SELECT row_security_active(%s::regclass)", [table])
                assert cursor.fetchone() == (True,)
            with rls_transaction(str(tenant.pk)):
                assert set(AgentPolicy.objects.values_list("tenant_id", flat=True)) == {
                    tenant.pk
                }
                assert not AgentEvent.objects.filter(tenant_id=foreign.pk).exists()
                assert (
                    AgentPolicy.objects.filter(tenant_id=foreign.pk).update(rules={})
                    == 0
                )
                with pytest.raises(DatabaseError), transaction.atomic():
                    AgentEvent.objects.create(
                        tenant_id=foreign.pk, agent_key=COST, event="unexpected"
                    )
                with pytest.raises(DatabaseError), transaction.atomic():
                    AgentEvent.objects.filter(tenant_id=tenant.pk).delete()
        finally:
            cursor.execute("RESET ROLE")


def test_repository_enrolment_and_revocation_are_tenant_scoped(
    connection, tenants_fixture, enabled_agent_policies, monkeypatch
):
    from hashlib import sha256

    from api.models import AgentSource, Provider
    from architecture_evidence import repository_access as repos
    from architecture_evidence.remediation_scope import (
        RemediationScopeError,
        source_binding,
    )

    monkeypatch.setenv("OSTYA_REMEDIATION_ENABLED", "true")
    fetch = Mock(return_value="{}")
    resolve = Mock()
    monkeypatch.setattr(repos, "snapshot", fetch)
    monkeypatch.setattr(repos, "resolve_binding", resolve)
    grants = []
    finding = str(uuid4())
    for n, tenant in enumerate(tenants_fixture[:2]):
        role = Role.objects.get(tenant=tenant)
        provider = (
            connection.provider
            if n == 0
            else Provider.objects.create(
                tenant=tenant,
                provider="aws",
                uid="999999999998",
                connected=True,
                alias="lab",
            )
        )
        doc = {
            "tenant_id": str(tenant.pk),
            "provider_id": str(provider.pk),
            "read_roles": [str(role.pk)],
            "installation_id": n + 1,
            "repository_id": n + 50,
            "review_id": str(uuid4()),
            "design_id": str(uuid4()),
            "source_ref": "refs/heads/main",
            "scope": {
                "revision_id": str(uuid4()),
                "snapshot_id": str(uuid4()),
                "finding_id": finding,
                "finding_state": "FAIL",
                "check_id": "s3_bucket_public_access",
                "resource_arn": "arn:aws:s3:::orders",
                "template_path": "template.json",
                "repository": f"tenant{n}/orders",
                "base_commit": "a" * 40,
                "logical_id": "Orders",
                "access_intent": "private",
                "source_sha256": sha256(b"{}").hexdigest(),
            },
        }
        with pytest.raises(RemediationScopeError):
            repos.register(tenants_fixture[1 - n].pk, doc)
        source_id = repos.register(tenant.pk, doc)
        assert source_binding(tenant.pk, role, finding)["binding_id"] == str(source_id)
        grants.append((tenant, role, source_id))
    assert fetch.call_count == resolve.call_count == 2
    a, b = grants
    with pytest.raises(RemediationScopeError):
        repos.revoke(a[0].pk, b[2])
    assert source_binding(a[0].pk, b[1], finding) is None
    repos.revoke(a[0].pk, a[2])
    assert AgentSource.objects.get(pk=a[2]).binding == {}
    assert source_binding(a[0].pk, a[1], finding) is None
    assert (
        source_binding(b[0].pk, b[1], finding)["scope"]["repository"]
        == "tenant1/orders"
    )


def test_organisation_ceiling_independent_of_role_limits(
    connection, authenticated_client, monkeypatch
):
    role = Role.objects.get(tenant_id=connection.tenant_id)
    monkeypatch.setenv("OSTYA_MONTHLY_AGENT_RUN_LIMIT", "0")
    assert configure(authenticated_client, role, budget=500).status_code == 200
    assert create_request(authenticated_client, connection, uuid4()).status_code == 429
    assert not AgentJob.objects.filter(tenant_id=connection.tenant_id).exists()


def test_removed_member_cannot_get_history(
    connection, authenticated_client, enabled_agent_policies, create_test_user
):
    from api.models import Membership

    job_id = create_request(authenticated_client, connection, uuid4()).json()["data"][
        "id"
    ]
    Membership.objects.filter(
        user=create_test_user, tenant_id=connection.tenant_id
    ).delete()
    for path in (
        reverse("agent-job-list"),
        reverse("agent-job-detail", kwargs={"pk": job_id}),
        reverse("agent-job-policy"),
    ):
        assert authenticated_client.get(path).status_code in (401, 403)


@pytest.mark.parametrize("family", ["cost", "jobs", "remediation"])
def test_issued_aws_grant_is_short_lived_and_unique(family, tenants_fixture):
    from types import SimpleNamespace

    from architecture_evidence.agent_storage import attempt_credentials

    issuer = Mock()
    issuer.assume_role.return_value = {"Credentials": {"marker": "temporary"}}
    job = SimpleNamespace(
        pk=uuid4(), attempt_id=uuid4(), tenant_id=tenants_fixture[0].pk
    )
    with pytest.raises(ValueError):
        attempt_credentials(issuer, None, "bucket", family, job)
    issuer.assume_role.assert_not_called()
    for tenant in tenants_fixture[:2]:
        job.tenant_id = tenant.pk
        assert (
            attempt_credentials(issuer, "role", "bucket", family, job)["marker"]
            == "temporary"
        )
        params = issuer.assume_role.call_args.kwargs
        assert params["DurationSeconds"] == 900
        assert str(tenant.pk) in params["Policy"]
        assert len(params["Policy"]) <= 2048
    assert (
        issuer.assume_role.call_args_list[0].kwargs["Policy"]
        != issuer.assume_role.call_args_list[1].kwargs["Policy"]
    )
