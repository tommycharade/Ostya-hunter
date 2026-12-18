"""Exercise production DB aliases with synthetic identities in the isolated harness only."""

import os

import django


def main():
    import hashlib
    import json
    import secrets
    from concurrent.futures import ThreadPoolExecutor
    from datetime import timedelta
    from unittest.mock import patch
    from uuid import uuid4

    from api.db_utils import rls_transaction
    from api.models import (
        AgentJob,
        AgentPolicy,
        AgentSource,
        ArchitectureDesign,
        ArchitectureDesignRevision,
        CostConnection,
        DiscoveryDetector,
        DiscoverySource,
        DiscoveryGrant,
        DiscoveryRuntime,
        Membership,
        Provider,
        Resource,
        Role,
        Tenant,
        User,
    )
    from architecture_evidence import agent_access as access
    from architecture_evidence import agent_lifecycle as lifecycle
    from architecture_evidence import cost_jobs
    from architecture_evidence.agent_access import COST, PATCH, THREAT
    from architecture_evidence.contract import canonical_bytes
    from architecture_evidence.remediation_transport import encode_json
    from django.core.management import call_command
    from django.db import connections
    from django.test import Client
    from django.urls import reverse
    from django.utils import timezone
    from tasks.jobs.deletion import delete_tenant

    call_command("agent_database")
    os.environ.update(
        OSTYA_REMEDIATION_ENABLED="true",
        OSTYA_THREAT_MODELLER_ENABLED="true",
        OSTYA_CLOUD_COST_ANALYST_ENABLED="true",
        OSTYA_COST_ARTIFACT_BUCKET="synthetic",
    )

    def post(client, name, kind, attributes, status, **headers):
        response = client.post(
            reverse(name),
            data=json.dumps({"data": {"type": kind, "attributes": attributes}}),
            content_type="application/vnd.api+json",
            **headers,
        )
        assert response.status_code == status, (name, response.status_code)
        return response

    def onboard(i):
        client = Client()
        login = {
            "email": f"tenant-{i}@example.org",
            "password": secrets.token_urlsafe(36) + "Aa1!",
        }
        post(client, "user-list", "users", {**login, "name": "Customer"}, 201)
        auth = post(client, "token-obtain", "tokens", login, 200)
        client.defaults["HTTP_AUTHORIZATION"] = (
            "Bearer " + auth.data["attributes"]["access"]
        )
        user = User.objects.using("admin").get(email=login["email"])
        tenant = Membership.objects.using("admin").get(user=user).tenant_id
        with rls_transaction(str(tenant)):
            assert User.objects.count() == Membership.objects.count() == 1
            role = str(Role.objects.get(tenant_id=tenant).pk)
            provider = Provider.objects.create(
                tenant_id=tenant,
                provider="aws",
                alias="Same name",
                uid=f"0000000000{i:02d}",
                connected=True,
            )
            link = CostConnection.objects.create(
                tenant_id=tenant,
                provider=provider,
                account=provider.uid,
                role_arn=f"arn:aws:iam::{provider.uid}:role/read",
                external_id=str(uuid4()),
                enabled=True,
            )
        policy = {
            "agent_key": COST,
            "enabled": True,
            "read_roles": [role],
            "run_roles": [role],
            "download_roles": [role],
            "monthly_limit": 1,
        }
        for agent in (THREAT, PATCH, COST):
            post(
                client,
                "agent-job-policy",
                "agent-jobs",
                {**policy, "agent_key": agent},
                200,
            )
        assert client.get(reverse("discovery-list")).status_code == 403
        post(
            client,
            "discovery-access",
            "discovery-sources",
            {
                "enabled": True,
                "read": [role],
                "scan": [],
                "configure": [],
                "review": [],
                "evidence": [],
                "export": [],
            },
            200,
        )
        assert client.get(reverse("discovery-export")).status_code == 403
        return client, tenant, link

    a, b = onboard(1), onboard(2)
    assert a[1] != b[1]

    def add_source(pair):
        _, tenant, link = pair
        with rls_transaction(str(tenant)):
            bucket = Resource.objects.create(
                tenant_id=tenant,
                provider_id=link.provider_id,
                uid=f"arn:aws:s3:::synthetic-{tenant}",
                name="Same bucket label",
                region="eu-west-1",
                service="s3",
                type="bucket",
            )
            source = DiscoverySource.objects.create(
                tenant_id=tenant,
                resource=bucket,
                binding=uuid4(),
                scope={"kind": "s3"},
            )
            grant = DiscoveryGrant.objects.create(
                tenant_id=tenant,
                source=source,
                revision=1,
                state="historical",
                fingerprint="a" * 64,
                digest="b" * 64,
                sealed=b"synthetic",
            )
            DiscoveryRuntime.objects.create(
                tenant_id=tenant,
                grant=grant,
                revision=1,
                secret_arn="synthetic",
                secret_version="v1",
                expires=timezone.now(),
            )
            DiscoveryDetector.objects.create(
                tenant_id=tenant,
                family=source.pk,
                actor=uuid4(),
                revision=1,
                name="Synthetic marker",
                classification="Internal",
                enabled=True,
                sealed=b"synthetic",
            )
            return source.pk

    source_a, source_b = add_source(a), add_source(b)
    discovery = reverse("discovery-list")
    for owner, own, foreign in ((a, source_a, source_b), (b, source_b, source_a)):
        with rls_transaction(str(owner[1])):
            assert list(DiscoverySource.objects.values_list("pk", flat=True)) == [own]
            assert list(DiscoveryGrant.objects.values_list("source_id", flat=True)) == [
                own
            ]
            assert list(
                DiscoveryRuntime.objects.values_list("grant__source_id", flat=True)
            ) == [own]
            assert list(DiscoveryDetector.objects.values_list("family", flat=True)) == [
                own
            ]
        assert owner[0].get(reverse("discovery-detectors")).status_code == 403
        assert owner[0].get(reverse("discovery-candidates")).status_code == 403
        visible = owner[0].get(discovery)
        assert visible.status_code == 200
        assert [item["id"] for item in visible.json()["data"]] == [str(own)]
        assert owner[0].get(f"{discovery}/{foreign}").status_code == 404
    print(
        "Discovery sources, approvals and runtime revisions isolated across agent workspaces",
        flush=True,
    )

    print(
        "Two independent signups, sign-ins, restricted identities and isolated provider bindings passed",
        flush=True,
    )
    key = str(uuid4())

    def submit(pair, own, expected_code):
        client, tenant, link = pair
        scope = {
            "connection_id": str(own.pk),
            "period": "month_to_date",
            "metric": "UnblendedCost",
        }
        result = post(
            client,
            "agent-job-list",
            "agent-jobs",
            {"agent_key": COST, "mode": "account_cost_comparison", "scope": scope},
            expected_code,
            HTTP_IDEMPOTENCY_KEY=key,
        )
        if expected_code == 202:
            return result.json()["data"]["id"]

    def parallel(pair):
        try:
            return submit(pair, pair[2], 202)
        finally:
            connections.close_all()

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.map(parallel, [a, b])
    assert first != second
    for owner, other, own, foreign in ((a, b, first, second), (b, a, second, first)):
        assert submit(owner, owner[2], 202) == own
        submit(owner, other[2], 404)
        with rls_transaction(str(owner[1])):
            assert AgentJob.objects.count() == AgentPolicy.objects.count() == 1
            assert not AgentJob.objects.filter(pk=foreign).exists()
        for action in ("detail", "artifact", "cancel"):
            path = reverse("agent-job-" + action, kwargs={"pk": foreign})
            read = owner[0].post if action == "cancel" else owner[0].get
            assert read(path).status_code == 404
    print(
        "Parallel admission, idempotency, foreign result and cancellation denial passed",
        flush=True,
    )

    class Store:
        def put(self, job, report):
            assert (
                report["account"]
                == {a[1]: a[2].account, b[1]: b[2].account}[job.tenant_id]
            )
            return "synthetic-version"

    # Synthetic model outputs exercise the real admission, publication, RLS and
    # download paths. No GitHub installation, model, queue or task is invoked.
    work = []
    keys = {THREAT: uuid4(), PATCH: uuid4()}
    for ix, pair in enumerate((a, b), start=1):
        _, tenant, link = pair
        with rls_transaction(str(tenant)):
            actor = Membership.objects.get(tenant_id=tenant).user_id
            role = Role.objects.get(tenant_id=tenant)
            design = ArchitectureDesign.objects.create(
                tenant_id=tenant,
                provider_id=link.provider_id,
                source_scan_id=uuid4(),
                source_snapshot_id=uuid4(),
                source_view_id=uuid4(),
                source_digest="f" * 64,
                creation_key="same-order-design",
            )
            revision = ArchitectureDesignRevision.objects.create(
                tenant_id=tenant,
                design=design,
                author_id=actor,
                number=1,
                payload={},
                digest="a" * 64,
            )
            source = AgentSource.objects.create(
                tenant_id=tenant,
                provider_id=link.provider_id,
                finding_id=uuid4(),
                installation_id=ix,
                repository_id=ix,
                read_roles=[str(role.pk)],
                binding={"scope": {"repository": f"org{ix}/orders"}},
            )
            for agent in (THREAT, PATCH):
                access.admit(tenant, actor, agent, keys[agent])
                now = timezone.now()
                assessment = access.create_admitted_job(
                    tenant_id=tenant,
                    author_id=actor,
                    agent_key=agent,
                    revision=revision,
                    state="running",
                    idempotency_key=keys[agent],
                    next_reconcile_at=now,
                    deadline_at=now + timedelta(minutes=5),
                    source_refs={"binding_id": str(source.pk)}
                    if agent == PATCH
                    else {},
                )
                work.append((pair, assessment))

    def publish(pair, job):
        try:
            with rls_transaction(str(job.tenant_id)):
                result = {"account": pair[2].account, "type": job.agent_key}
                payload = (encode_json if job.agent_key == PATCH else canonical_bytes)(
                    result
                )
                assert (
                    access.transition(
                        job,
                        AgentJob.objects.filter(pk=job.pk, state="running"),
                        {
                            "state": "succeeded",
                            "result": result,
                            "report_version": "fixture",
                            "report_digest": hashlib.sha256(payload).hexdigest(),
                        },
                    )
                    == 1
                )
        finally:
            connections.close_all()

    def reconcile(pair, job):
        try:
            cost_jobs.reconcile_cost_job(str(pair[1]), job)
        finally:
            connections.close_all()

    with (
        patch.object(cost_jobs, "billing_client", lambda c: c.account),
        patch.object(
            cost_jobs, "compare_costs", lambda client, **kw: {"account": client}
        ),
        patch.object(cost_jobs, "explain_costs", lambda *args: {}),
        patch.object(cost_jobs, "CostStorage", Store),
    ):
        with ThreadPoolExecutor(max_workers=6) as pool:
            runs = [pool.submit(reconcile, a, first), pool.submit(reconcile, b, second)]
            runs.extend(pool.submit(publish, pair, job) for pair, job in work)
            for run in runs:
                run.result()
    for pair, job in work:
        path = reverse("agent-job-artifact", kwargs={"pk": job.pk})
        other = b if pair is a else a
        report = pair[0].get(path)
        assert report.status_code == 200 and report.json() == {
            "account": pair[2].account,
            "type": job.agent_key,
        }
        assert other[0].get(path).status_code == 404
    print("Six parallel completions across all three agents passed", flush=True)
    for owner, other, own, foreign in ((a, b, first, second), (b, a, second, first)):
        report = owner[0].get(reverse("agent-job-artifact", kwargs={"pk": own}))
        assert (
            report.status_code == 200 and report.json()["account"] == owner[2].account
        )
        assert (
            owner[0]
            .get(reverse("agent-job-artifact", kwargs={"pk": foreign}))
            .status_code
            == 404
        )
        assert (
            other[2].account.encode()
            not in owner[0].get(reverse("agent-job-list")).content
        )
        assert foreign.encode() not in owner[0].get(reverse("agent-job-audit")).content
    print(
        "Concurrent synthetic workers, completed downloads, history and audit isolation passed"
    )

    key = str(uuid4())
    for pair in (a, b):
        submit(pair, pair[2], 429)
        assert b"budget_denied" in pair[0].get(reverse("agent-job-audit")).content
    remove = reverse("tenant-detail", kwargs={"pk": a[1]})
    assert a[0].delete(remove).status_code == 403
    lifecycle.freeze(a[1])
    assert (
        a[0].get(reverse("agent-job-artifact", kwargs={"pk": first})).status_code == 404
    )
    with rls_transaction(str(a[1])):
        AgentPolicy.objects.filter(tenant_id=a[1]).update(
            frozen_at=timezone.now() - timedelta(hours=2)
        )
    lifecycle.purge(a[1], lambda *_: None)
    assert lifecycle.deletion_ready(a[1])
    assert (
        b[0].get(reverse("agent-job-artifact", kwargs={"pk": second})).status_code
        == 200
    )
    print(
        "Per-tenant budget denials, audit durability, freeze, SQL erasure and unaffected neighbour passed"
    )

    with patch("api.v1.views.delete_tenant_task.apply_async") as scheduled:
        assert a[0].delete(remove).status_code == 204
        scheduled.assert_called_once_with(kwargs={"tenant_id": str(a[1])})
    with (
        patch("tasks.jobs.deletion.graph_database.drop_database"),
        patch("tasks.jobs.deletion.graph_database.drop_subgraph"),
    ):
        delete_tenant(str(a[1]))
    assert not Tenant.objects.using("admin").filter(pk=a[1]).exists()
    with rls_transaction(str(a[1])):
        assert not DiscoverySource.objects.filter(pk=source_a).exists()
        assert not DiscoveryDetector.objects.exists()
    with rls_transaction(str(b[1])):
        assert DiscoveryDetector.objects.get().family == source_b
    assert b[0].get(f"{discovery}/{source_b}").status_code == 200
    assert (
        b[0].get(reverse("agent-job-artifact", kwargs={"pk": second})).status_code
        == 200
    )
    print(
        "Authorised customer deletion, background cleanup and unaffected second organisation passed"
    )


if __name__ == "__main__":
    assert (
        os.environ["POSTGRES_HOST"] == "database"
        and os.environ["POSTGRES_DB"] == "isolation"
    )
    assert not os.getenv("POSTGRES_ADMIN_PASSWORD")
    django.setup()
    main()
