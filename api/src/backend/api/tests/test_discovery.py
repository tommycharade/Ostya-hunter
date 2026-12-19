from datetime import timedelta
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
from api.db_utils import rls_transaction
from api.models import (
    ArchitectureDesign,
    ArchitectureDesignRevision,
    ArchitectureSnapshot,
    DiscoveryAttempt,
    DiscoveryFinding,
    DiscoveryRun,
    DiscoverySource,
    DiscoveryUnit,
)
from api.v1.discovery import DiscoveryViewSet
from data_discovery.service import context, create_policy, create_run, finish, review
from data_discovery.workload import scheduled, submit
from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

pytestmark = pytest.mark.django_db


def test_idempotency_and_visibility(
    resources_fixture, discovery_admin, create_test_user
):
    asset = resources_fixture[0]
    asset.provider.connected = True
    asset.provider.save()
    actor = create_test_user.pk
    with rls_transaction(str(asset.tenant_id)):
        source = DiscoverySource.objects.create(
            tenant_id=asset.tenant_id,
            resource=asset,
            binding=uuid4(),
            scope={"kind": "s3"},
            actor=actor,
            validated=True,
        )
        policy = create_policy(
            source,
            actor,
            {
                "units": 5,
                "bytes": 4096,
                "seconds": 300,
                "mode": "full",
                "rule": "prohibit",
                "hours": 1,
            },
        )
        key = str(uuid4())
        run = create_run(source, actor, key, policy)
        assert create_run(source, actor, key, policy).pk == run.pk
        assert DiscoveryRun.objects.filter(source=source).count() == 1
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL ROLE test")
    with rls_transaction(str(asset.tenant_id)):
        assert DiscoveryRun.objects.filter(pk=run.pk).exists()
        assert DiscoveryRun.objects.filter(pk=run.pk).update(state="RUNNING") == 1
    with rls_transaction(str(uuid4())):
        assert not DiscoveryRun.objects.filter(pk=run.pk).exists()
        assert not DiscoverySource.objects.filter(pk=source.pk).exists()


@pytest.fixture
def discovery_admin(authenticated_client, tenants_fixture):
    return grant_admin(tenants_fixture[0])


def grant_admin(tenant):
    from api.models import AgentPolicy, Role
    from data_discovery.access import ACTIONS

    role = Role.objects.get(tenant=tenant, name="admin")
    AgentPolicy.objects.update_or_create(
        tenant=tenant,
        defaults={
            "discovery": {
                "enabled": True,
                **{right: [str(role.id)] for right in ACTIONS},
            }
        },
    )
    return role


@pytest.mark.usefixtures("discovery_admin")
def test_source_api(authenticated_client, resources_fixture, tenants_fixture):
    import json

    from django.urls import reverse

    a = resources_fixture[0]
    a.provider.connected = True
    a.provider.save()
    source = DiscoverySource.objects.create(
        tenant_id=a.tenant_id,
        resource=a,
        binding=uuid4(),
        scope={"kind": "s3"},
        validated=True,
    )
    other = DiscoverySource.objects.create(
        tenant_id=tenants_fixture[1].id,
        resource=a,
        binding=uuid4(),
        scope={"kind": "s3"},
    )
    path = reverse("discovery-list")
    response = authenticated_client.get(path)
    assert response.status_code == 200, response.content
    assert [r["id"] for r in response.json()["data"]] == [str(source.pk)]
    assert authenticated_client.get(f"{path}/{other.id}").status_code == 404

    def post(attrs):
        return authenticated_client.post(
            f"{path}/{source.pk}/run",
            json.dumps({"data": {"type": "discovery-sources", "attributes": attrs}}),
            content_type="application/vnd.api+json",
        )

    key = str(uuid4())
    assert post({"key": key, "role": "bad"}).status_code == 400
    body = {
        "key": key,
        "units": 10,
        "bytes": 4096,
        "hours": 1,
        "seconds": 180,
        "mode": "full",
        "rule": "prohibit",
        "frequency": 0,
    }
    queued = post(body)
    assert queued.status_code == 202, queued.content
    assert post(body).status_code == 202
    assert source.runs.count() == 1


@pytest.fixture
def approved(resources_fixture, discovery_admin, create_test_user):
    asset = resources_fixture[0]
    asset.provider.connected = True
    asset.provider.save()
    actor = create_test_user.pk
    source = DiscoverySource.objects.create(
        tenant_id=asset.tenant_id,
        resource=asset,
        binding=uuid4(),
        scope={"kind": "s3"},
        actor=actor,
        validated=True,
    )
    policy = create_policy(
        source,
        actor,
        {
            "units": 5,
            "bytes": 4096,
            "seconds": 300,
            "mode": "full",
            "rule": "prohibit",
            "hours": 1,
            "frequency": 1,
        },
    )
    return source, policy


def attempt_for(source, policy, issue=None):
    run = create_run(
        source,
        source.actor,
        str(uuid4()),
        policy,
        intent="verify" if issue else "scan",
        issue=issue,
    )
    run.state = "RUNNING"
    run.save()
    return DiscoveryAttempt.objects.create(
        run=run,
        tenant_id=source.tenant_id,
        task="arn:aws:ecs:eu-west-2:111111111111:task/one/" + "a" * 32,
        execution=str(uuid4()),
        deadline=timezone.now() + timedelta(minutes=5),
        state="RUNNING",
    )


@patch("data_discovery.workload.may_manage_scan", return_value=True)
def post(attempt, op, _authorised, **payload):
    return submit(
        attempt.run.source,
        {
            "cluster": "arn:aws:ecs:eu-west-2:111111111111:cluster/one",
            "locator_key": "fake-opaque-locator",
        },
        dict(
            run=attempt.run.pk, attempt=attempt.pk, task=attempt.task, op=op, **payload
        ),
    )


def row(outcome="FULL", match=False):
    return {
        "locator": "b" * 64,
        "version": "c" * 64,
        "bytes": 0 if outcome == "DENIED" else 10,
        "format": "csv",
        "outcome": outcome,
        "fields": 0 if outcome == "DENIED" else 1,
        "hits": [{"position": [1, 0], "offset": 2, "entity": "UK_NINO", "score": 0.85}]
        if match
        else [],
    }


def complete(attempt, success=True):
    post(attempt, "manifest", manifest={"count": 1, "reason": "END"})
    attempt.refresh_from_db()
    run = DiscoveryRun.objects.get(id=attempt.run.id)
    finish(run, attempt, success)
    return run


def test_replay_and_verification(approved):
    source, policy = approved
    first = attempt_for(source, policy)
    for _ in range(2):
        post(first, "unit", unit=row(match=True))
    assert DiscoveryUnit.objects.filter(attempt=first).count() == 1
    run = complete(first)
    assert (
        run.coverage == "FULL"
        and run.summary["matches"] == {"UK_NINO": 1}
        and run.summary["bytes"] == 10
    )
    issue = DiscoveryFinding.objects.get(policy=policy)
    second = attempt_for(source, policy, issue)
    post(second, "unit", unit=row("DENIED"))
    assert complete(second).coverage == "NONE"
    issue.refresh_from_db()
    assert issue.status == "OPEN"
    third = attempt_for(source, policy, issue)
    post(third, "unit", unit=row())
    complete(third)
    issue.refresh_from_db()
    assert issue.status == "RESOLVED"
    assert issue.events.filter(action="CONTENT_NOT_FOUND_IN_INSPECTED_SCOPE").exists()


def test_cancel_rejects_late_units(approved):
    source, policy = approved
    attempt = attempt_for(source, policy)
    post(attempt, "unit", unit=row(match=True))
    run = attempt.run
    run.refresh_from_db()
    run.state = "CANCEL_REQUESTED"
    run.save()
    with pytest.raises(ValueError):
        post(attempt, "check")
    run.refresh_from_db()
    finish(run, attempt, False)
    assert (run.state, run.coverage) == ("CANCELLED", "PARTIAL")
    assert run.summary["matches"] == {"UK_NINO": 1}


def test_stale_task_invalid_output_and_missing_manifest(approved):
    source, policy = approved
    attempt = attempt_for(source, policy)
    with pytest.raises(ValueError):
        post(attempt, "unit", unit={**row(), "sample": "never retain"})
    attempt.task = attempt.task.replace("a" * 32, "f" * 32)
    with pytest.raises(ValueError):
        post(attempt, "unit", unit=row())
    attempt.refresh_from_db()
    finish(attempt.run, attempt, True)
    assert (
        attempt.run.state == "FAILED"
        and not DiscoveryUnit.objects.filter(attempt=attempt).exists()
    )


def test_finding_actions_only_lock_the_finding(approved):
    source, policy = approved
    attempt = attempt_for(source, policy)
    post(attempt, "unit", unit=row(match=True))
    complete(attempt)
    finding = DiscoveryFinding.objects.get(policy=policy)

    # The application role has no UPDATE privilege on the joined policy.
    with CaptureQueriesContext(connection) as queries:
        assert DiscoveryViewSet().issue(source, finding.pk) == finding
    locks = [row["sql"] for row in queries if "FOR UPDATE" in row["sql"]]
    assert len(locks) == 1
    assert locks[0].endswith('FOR UPDATE OF "api_discoveryfinding"')


def test_exception_preserves_evidence(approved):
    source, policy = approved
    first = attempt_for(source, policy)
    post(first, "unit", unit=row(match=True))
    complete(first)
    issue = DiscoveryFinding.objects.get(policy=policy)
    review(issue, source.actor, "EXCEPTION", "Temporary authorisation", days=7)
    second = attempt_for(source, policy, issue)
    post(second, "unit", unit=row(match=True))
    complete(second)
    issue.refresh_from_db()
    assert issue.status == "EXCEPTION" and issue.expires > timezone.now()
    assert issue.events.filter(action="OBSERVED").count() == 2


def test_occurrence_replay(approved):
    source, policy = approved
    b = {"schedule": "hourly"}
    event = {"time": timezone.now().isoformat(), "arn": "hourly"}
    with patch("data_discovery.workload.may_manage_scan", return_value=True):
        scheduled(source, b, event)
        scheduled(source, b, event)
    assert source.runs.get().policy == policy


def test_exact_architecture(approved, scans_fixture):
    source, _ = approved
    asset = source.resource
    node = {
        "id": "approved-node",
        "nativeId": asset.uid,
        "accountId": asset.provider.uid,
        "region": asset.region,
        "service": asset.service,
    }
    snapshot = ArchitectureSnapshot.objects.create(
        tenant_id=asset.tenant_id,
        scan=scans_fixture[0],
        digest="a" * 64,
        payload={"resources": [node]},
    )
    design = ArchitectureDesign.objects.create(
        tenant_id=asset.tenant_id,
        provider=asset.provider,
        source_scan_id=snapshot.scan_id,
        source_snapshot_id=snapshot.id,
        source_view_id=snapshot.id,
        source_digest=snapshot.digest,
        creation_key="fixture",
    )
    ArchitectureDesignRevision.objects.create(
        tenant_id=asset.tenant_id,
        design=design,
        number=1,
        digest="b" * 64,
        author_id=source.actor,
        payload={
            "graph": {
                "resources": [{"id": node["id"], "state": "observed", "source": node}]
            }
        },
    )
    assert context(source)["design"] == str(design.id)
    asset.region = "eu-west-3"
    assert context(source)["association"] == "UNMATCHED"


def test_signed_workload_route_and_replay(client, approved):
    import hmac
    import json
    import time

    from django.urls import reverse

    source, policy = approved
    source.resource.provider.connected = True
    source.resource.provider.save()
    a = attempt_for(source, policy)
    b = {
        "tenant": str(source.tenant_id),
        "worker_key": uuid4().hex,
        "cluster": "arn:aws:ecs:eu-west-2:111111111111:cluster/one",
    }
    url = reverse("discovery-callback", kwargs={"binding": source.binding})
    body = json.dumps(
        {
            "run": str(a.run_id),
            "attempt": str(a.id),
            "task": a.task,
            "op": "unit",
            "unit": row(match=True),
        }
    ).encode()

    def deliver(key, skew=0, body=body):
        stamp = str(int(time.time()) + skew)
        mac = hmac.digest(key.encode(), stamp.encode() + b"." + body, "sha256").hex()
        return client.post(
            url,
            body,
            content_type="application/json",
            HTTP_DISCOVERY_TIME=stamp,
            HTTP_DISCOVERY_SIGNATURE=mac,
        )

    with (
        patch(
            "data_discovery.workload.bindings", return_value={str(source.binding): b}
        ),
        patch("data_discovery.workload.approved_scope", return_value=source.scope),
        patch("data_discovery.workload.may_manage_scan", return_value=True) as allowed,
    ):
        assert deliver(uuid4().hex).status_code == 403
        contradictory = json.dumps(
            {**json.loads(body), "unit": dict(row("SAMPLED_OUT"), fields=0, bytes=0)}
        ).encode()
        assert deliver(b["worker_key"], body=contradictory).status_code == 403
        for skew in (-120, 120):
            assert deliver(b["worker_key"], skew).status_code == 403
        assert not DiscoveryUnit.objects.filter(attempt=a).exists()
        assert deliver(b["worker_key"]).status_code == 200
        assert deliver(b["worker_key"]).status_code == 200
        assert DiscoveryUnit.objects.filter(attempt=a).count() == 1
        allowed.return_value = False
        assert deliver(b["worker_key"]).status_code == 403
        allowed.return_value = True
        b["tenant"] = str(uuid4())
        assert deliver(b["worker_key"]).status_code == 403


def test_fixed_log_window_repeated_exactly(approved):
    source, _ = approved
    source.scope = {"kind": "logs"}
    source.save()
    end = timezone.now() - timedelta(days=1)
    policy = create_policy(
        source,
        source.actor,
        {
            "units": 10,
            "bytes": 4096,
            "seconds": 240,
            "hours": 1,
            "rule": "prohibit",
            "mode": "full",
            "until": end.isoformat(),
        },
    )
    first = attempt_for(source, policy)
    post(
        first,
        "unit",
        unit=dict(
            row(match=True),
            timestamp=first.run.context["start"],
            ingestion=first.run.context["end"],
            format="text",
        ),
    )
    initial = complete(first)
    assert initial.context["end"] == int(end.timestamp() * 1000)
    assert initial.context["end"] - initial.context["start"] == 3600000
    again = attempt_for(source, policy, DiscoveryFinding.objects.get(policy=policy))
    assert again.run.context["start"] == initial.context["start"]


@pytest.mark.usefixtures("discovery_admin")
def test_controller_round_trip(approved, authenticated_client):
    from botocore.exceptions import ClientError
    from data_discovery.controller import reconcile
    from django.urls import reverse

    source, policy = approved
    source.resource.provider.connected = True
    source.resource.provider.save()
    run = create_run(source, source.actor, str(uuid4()), policy)
    b = {
        "cluster": "arn:aws:ecs:eu-west-2:111111111111:cluster/one",
        "machine": "arn:aws:states:eu-west-2:111111111111:stateMachine:test",
        "definition": "t:1",
        "digest": "sha256:test",
        "tenant": str(source.tenant_id),
        "locator_key": "local",
    }
    sfn, ecs = Mock(), Mock()
    sfn.describe_execution.side_effect = ClientError(
        {"Error": {"Code": "ExecutionDoesNotExist"}}, "DescribeExecution"
    )
    with (
        patch("data_discovery.controller.may_manage_scan", return_value=True),
        patch("data_discovery.controller.approved_scope", return_value=source.scope),
    ):
        reconcile(source.binding, b, sfn, ecs)
        a = run.attempts.get()
        task = "arn:aws:ecs:eu-west-2:111111111111:task/one/" + "a" * 32
        with patch("data_discovery.workload.may_manage_scan", return_value=True):
            claim = {"op": "claim", "task": task, "run": run.pk, "attempt": a.pk}
            with pytest.raises(ValueError):
                submit(source, b, claim)
            sfn.describe_execution.side_effect = None
            sfn.describe_execution.return_value = {"status": "RUNNING"}
            ecs.list_tasks.return_value = {"taskArns": [task]}
            container = {"name": "scanner", "imageDigest": "sha256:wrong"}
            ecs.describe_tasks.return_value = {
                "tasks": [
                    {
                        "taskArn": task,
                        "lastStatus": "RUNNING",
                        "startedBy": str(a.pk),
                        "taskDefinitionArn": b["definition"],
                        "containers": [container],
                    }
                ]
            }
            reconcile(source.binding, b, sfn, ecs)
            with pytest.raises(ValueError):
                submit(source, b, claim)
            container["imageDigest"] = b["digest"]
            reconcile(source.binding, b, sfn, ecs)
            with pytest.raises(ValueError):
                submit(source, b, {**claim, "task": task[:-1] + "b"})
            with pytest.raises(ValueError):
                submit(source, b, {**claim, "op": "unit", "unit": row()})
            data = submit(
                source, b, {"op": "claim", "task": task, "run": run.pk, "attempt": a.pk}
            )
            assert data["units"] == 5
        a.refresh_from_db()
        post(a, "unit", unit=row(match=True))
        denied = row("DENIED")
        denied["locator"] = "d" * 64
        post(a, "unit", unit=denied)
        post(a, "manifest", manifest={"count": 2, "reason": "END"})
        sfn.describe_execution.side_effect = None
        sfn.describe_execution.return_value = {"status": "SUCCEEDED"}
        ecs.list_tasks.return_value = {"taskArns": []}
        ecs.describe_tasks.return_value = {
            "tasks": [
                {
                    "taskArn": task,
                    "lastStatus": "STOPPED",
                    "taskDefinitionArn": b["definition"],
                    "startedBy": str(a.pk),
                    "containers": [
                        {"name": "scanner", "exitCode": 0, "imageDigest": b["digest"]}
                    ],
                }
            ]
        }
        reconcile(source.binding, b, sfn, ecs)
        reconcile(source.binding, b, sfn, ecs)
        run.refresh_from_db()
        assert (run.state, run.coverage) == ("COMPLETED", "PARTIAL")
        assert run.summary["selected"] == sum(run.summary["outcomes"].values()) == 2
        assert policy.issues.count() == 1
    base = reverse("discovery-list")
    response = authenticated_client.get(
        base, {"filter[resource]": str(source.resource_id)}
    )
    assert response.status_code == 200, response.content
    report = response.json()["data"][0]["attributes"]["overview"]
    assert report["issues"][0]["entity"] == "UK_NINO"
    assert "locator" not in str(report)
    detail = authenticated_client.get(f"{base}/{source.pk}/runs/{run.pk}/units")
    assert detail.status_code == 200, detail.content
    assert len(detail.json()["data"]) == 2


def test_binding_is_scoped_and_versioned(aws_provider):
    from api.models import Resource
    from data_discovery.bindings import approved_scope

    asset = Resource.objects.create(
        tenant_id=aws_provider.tenant_id,
        provider=aws_provider,
        uid="arn:aws:s3:::example-bucket",
        name="Example",
        region="eu-west-2",
        service="s3",
        type="bucket",
    )
    b = {
        "account": aws_provider.uid,
        "tenant": str(asset.tenant_id),
        "resource": str(asset.id),
        "kind": "s3",
        "name": "example-bucket",
        "region": "eu-west-2",
        "processing": "111111111111",
        "label": "example",
        "prefix": "approved/",
        "locator_key": uuid4().hex,
        "digest": "digest",
        "definition": "t",
        "revision": 1,
    }
    scope = approved_scope(b, asset)
    assert scope != approved_scope({**b, "prefix": "unapproved/"}, asset)
    for changed in (
        {"region": "eu-west-1"},
        {"account": "wrong"},
        {"name": "different"},
        {"tenant": str(uuid4())},
    ):
        with pytest.raises(ValueError):
            approved_scope({**b, **changed}, asset)


@pytest.mark.usefixtures("discovery_admin")
def test_register_by_approved_reference(authenticated_client, aws_provider):
    import json

    from api.models import Resource
    from django.urls import reverse

    asset = Resource.objects.create(
        tenant_id=aws_provider.tenant_id,
        provider=aws_provider,
        uid="arn:aws:s3:::example-bucket",
        name="Example",
        region="eu-west-2",
        service="s3",
        type="bucket",
    )
    aws_provider.connected = True
    aws_provider.save()
    b = {
        "account": aws_provider.uid,
        "tenant": str(asset.tenant_id),
        "resource": str(asset.id),
        "kind": "s3",
        "name": "example-bucket",
        "region": "eu-west-2",
        "processing": "111111111111",
        "label": "example",
        "prefix": "approved/",
        "locator_key": uuid4().hex,
        "digest": "digest",
        "definition": "t",
        "revision": 1,
    }
    code = str(uuid4())
    url = reverse("discovery-list")

    def send(key):
        return authenticated_client.post(
            url,
            json.dumps(
                {"data": {"type": "discovery-sources", "attributes": {"binding": key}}}
            ),
            content_type="application/vnd.api+json",
        )

    with patch("data_discovery.bindings.bindings", return_value={code: b}):
        assert send(str(uuid4())).status_code == 404
        result = send(code)
        assert result.status_code == 201, result.content
        assert b["prefix"] not in result.content.decode()
        assert result.json()["data"]["attributes"]["validated"] is False
        b["tenant"] = str(uuid4())
        assert send(code).status_code == 404


def test_lost_launch_response_retry_and_cancel_before_retry(approved):
    from botocore.exceptions import ClientError
    from data_discovery.controller import reconcile

    source, policy = approved
    run = create_run(source, source.actor, str(uuid4()), policy)
    binding = {
        "tenant": str(source.tenant_id),
        "cluster": "cluster",
        "machine": "machine",
    }
    sfn, ecs = Mock(), Mock()
    sfn.describe_execution.side_effect = ClientError(
        {"Error": {"Code": "ExecutionDoesNotExist"}}, "DescribeExecution"
    )
    ecs.list_tasks.return_value = {"taskArns": []}
    with (
        patch("data_discovery.controller.may_manage_scan", return_value=True),
        patch("data_discovery.controller.approved_scope", return_value=source.scope),
    ):
        sfn.start_execution.side_effect = TimeoutError()
        with pytest.raises(TimeoutError):
            reconcile(source.binding, binding, sfn, ecs)
        sfn.start_execution.side_effect = None
        reconcile(source.binding, binding, sfn, ecs)
        assert (
            sfn.start_execution.call_args_list[0]
            == sfn.start_execution.call_args_list[1]
        )
        assert run.attempts.count() == 1
        sfn.describe_execution.side_effect = None
        sfn.describe_execution.return_value = {"status": "FAILED"}
        run.attempts.update(updated_at=timezone.now() - timedelta(minutes=2))
        reconcile(source.binding, binding, sfn, ecs)
        run.refresh_from_db()
        assert run.state == "REQUESTED"
        run.state = "CANCEL_REQUESTED"
        run.save()
        reconcile(source.binding, binding, sfn, ecs)
        run.refresh_from_db()
        assert run.state == "CANCELLED" and run.attempts.count() == 1


def test_expired_worker_cannot_write_or_resume(approved):
    source, policy = approved
    attempt = attempt_for(source, policy)
    post(attempt, "unit", unit=row(match=True))
    attempt.deadline = timezone.now() - timedelta(seconds=1)
    attempt.save()
    for op in ("claim", "check", "unit", "manifest"):
        with pytest.raises(ValueError):
            post(attempt, op)
    attempt.run.refresh_from_db()
    finish(attempt.run, attempt, False)
    assert (attempt.run.state, attempt.run.coverage) == ("FAILED", "PARTIAL")
    assert attempt.run.summary["matches"] == {"UK_NINO": 1}
    assert attempt.run.attempts.count() == 1


def test_reject_inconsistent_source_and_policy_tenants(approved):
    from rest_framework.exceptions import ValidationError

    source, policy = approved
    policy.tenant_id = uuid4()
    with pytest.raises(ValidationError):
        create_run(source, source.actor, str(uuid4()), policy)


def configure(monkeypatch, source, **settings):
    import json

    monkeypatch.setenv(
        "DISCOVERY_TENANT_CONTROLS", json.dumps({str(source.tenant_id): settings})
    )


def test_budget_fences_distinct_bindings_and_preserves_replay(approved, monkeypatch):
    from rest_framework.exceptions import ValidationError

    source, policy = approved
    other = DiscoverySource.objects.create(
        tenant_id=source.tenant_id,
        resource=source.resource,
        binding=uuid4(),
        scope=source.scope,
    )
    configure(monkeypatch, source, active=1, bytes=4096)
    key = str(uuid4())
    first = create_run(source, source.actor, key, policy)
    assert create_run(source, source.actor, key, policy).pk == first.pk
    with pytest.raises(ValidationError, match="active"):
        create_run(other, source.actor, str(uuid4()), intent="validate")
    first.state = "FAILED"
    first.finished = timezone.now()
    first.save()
    with pytest.raises(ValidationError, match="bytes"):
        create_run(other, source.actor, str(uuid4()), intent="validate")
    assert not other.runs.exists()
    source.runs.update(inserted_at=timezone.now() - timedelta(hours=25))
    create_run(other, source.actor, str(uuid4()), intent="validate")


def test_budget_configuration_fails_closed(approved, monkeypatch):
    from rest_framework.exceptions import ValidationError

    source, policy = approved
    for value in (0, -1, True, 1.5):
        configure(monkeypatch, source, units=value)
        with pytest.raises(ValidationError):
            create_run(source, source.actor, str(uuid4()), policy)
    assert not source.runs.exists()


def test_monitoring_and_expiration_are_scoped_and_safe(approved, monkeypatch):
    import json

    from api.models import DiscoveryEvent
    from data_discovery.operations import retention, status

    source, policy = approved
    a = attempt_for(source, policy)
    post(a, "unit", unit=row(match=True))
    complete(a)
    issue = DiscoveryFinding.objects.get(policy=policy)
    stale = attempt_for(source, policy)
    post(stale, "unit", unit=row("DENIED"))
    complete(stale)
    metrics = status(source)
    assert metrics["runs"] == 2 and metrics["inspected_bytes"] == 10
    assert metrics["outcomes"]["DENIED"] == 1 and "ACCESS_DENIED" in metrics["alerts"]
    assert "locator" not in json.dumps(metrics)
    past = timezone.now() - timedelta(days=16)
    source.runs.update(finished=past, inserted_at=past)
    DiscoveryEvent.objects.filter(source=source).update(inserted_at=past)
    live = attempt_for(source, policy)
    live.deadline = timezone.now() - timedelta(minutes=1)
    live.save()
    assert "LEASE_EXPIRED" in status(source)["alerts"]
    assert retention(source, apply=True)["eligible"] == 0
    configure(monkeypatch, source, retention_days=14, hold=True)
    assert retention(source, apply=True)["eligible"] == 0
    configure(monkeypatch, source, retention_days=14)
    assert retention(source, apply=False)["eligible"] == 1
    assert source.runs.count() == 3
    assert retention(source, apply=True)["deleted"] == 1
    assert DiscoveryUnit.objects.filter(attempt=a).count() == 1
    assert not DiscoveryUnit.objects.filter(attempt=stale).exists()
    assert source.runs.filter(pk=live.run_id).exists()
    assert not retention(source, apply=True)["deleted"]
    issue.status = "RESOLVED"
    issue.save()
    assert not retention(source, apply=True)["deleted"]
    DiscoveryFinding.objects.filter(pk=issue.pk).update(updated_at=past)
    assert retention(source, apply=True)["deleted"] == 1
    assert not policy.issues.exists()


def test_operator_commands_require_binding_and_hide_data(approved, monkeypatch):
    import json
    from io import StringIO

    from django.core.management import call_command
    from django.core.management.base import CommandError

    source, policy = approved
    configure(monkeypatch, source, retention_days=7)
    binding = str(source.binding)
    b = {
        "tenant": str(source.tenant_id),
        "resource": str(source.resource_id),
        "worker_key": "hidden-secret",
    }
    attempt = attempt_for(source, policy)
    post(attempt, "unit", unit=row())
    complete(attempt)
    with patch("api.management.commands.discovery.bindings", return_value={binding: b}):
        output = StringIO()
        call_command("discovery", "status", stdout=output)
        payload = json.loads(output.getvalue())
        assert payload["runs"] == 1 and payload["binding"] == binding
        assert (
            "hidden-secret" not in output.getvalue()
            and "locator" not in output.getvalue()
        )
        with pytest.raises(CommandError):
            call_command("discovery", "retention", "--apply")
        with pytest.raises(CommandError):
            call_command("discovery", "retention", "--binding", str(uuid4()), "--apply")
        output = StringIO()
        call_command("discovery", "retention", "--binding", binding, stdout=output)
        assert json.loads(output.getvalue())["deleted"] == 0
        assert source.runs.count() == 1


@pytest.mark.django_db(transaction=True)
def test_concurrent_requests_share_an_admission_limit(approved, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from django.db import connections
    from rest_framework.exceptions import ValidationError

    source, _ = approved
    configure(monkeypatch, source, active=1)
    other = DiscoverySource.objects.create(
        tenant_id=source.tenant_id,
        resource=source.resource,
        binding=uuid4(),
        scope=source.scope,
    )
    ready = Barrier(2)

    def request(pk):
        try:
            with rls_transaction(str(source.tenant_id)):
                candidate = DiscoverySource.objects.select_for_update().get(pk=pk)
                ready.wait(timeout=10)
                create_run(candidate, source.actor, str(uuid4()), intent="validate")
                return "accepted"
        except ValidationError as exc:
            assert "active" in str(exc)
            return "rejected"
        finally:
            connections.close_all()

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(request, [source.pk, other.pk])) == [
            "accepted",
            "rejected",
        ]


@pytest.mark.usefixtures("discovery_admin")
def test_cross_tenant_run_and_finding_routes_are_not_visible(
    authenticated_client, approved, tenants_fixture, provider_factory
):
    from api.models import Resource
    from django.urls import reverse

    source, policy = approved
    source.resource.provider.connected = True
    source.resource.provider.save()
    other = tenants_fixture[1]
    provider = provider_factory(tenant=other, connected=True)
    asset = Resource.objects.create(
        tenant=other,
        provider=provider,
        uid="arn:aws:s3:::other-fixture",
        name="Other",
        service="s3",
        region="eu-west-2",
        type="bucket",
    )
    grant_admin(other)
    foreign = DiscoverySource.objects.create(
        tenant=other,
        resource=asset,
        binding=uuid4(),
        actor=source.actor,
        scope={"kind": "s3"},
        validated=True,
    )
    foreign_policy = create_policy(foreign, foreign.actor, policy.settings)
    attempt = attempt_for(foreign, foreign_policy)
    post(attempt, "unit", unit=row(match=True))
    run = complete(attempt)
    issue = foreign_policy.issues.get()
    base = reverse("discovery-list")
    for parent in [source, foreign]:
        assert (
            authenticated_client.get(
                f"{base}/{parent.id}/runs/{run.pk}/units"
            ).status_code
            == 404
        )
        assert (
            authenticated_client.post(
                f"{base}/{parent.id}/findings/{issue.pk}/review",
                '{"data":{"type":"discovery-sources","attributes":{"action":"INVESTIGATING","reason":"test"}}}',
                content_type="application/vnd.api+json",
            ).status_code
            == 404
        )
        for path, attrs in (
            (f"runs/{run.pk}/cancel", {}),
            (f"findings/{issue.pk}/verify", {"key": str(uuid4())}),
        ):
            assert (
                authenticated_client.post(
                    f"{base}/{parent.id}/{path}",
                    {"data": {"type": "discovery-sources", "attributes": attrs}},
                    content_type="application/vnd.api+json",
                ).status_code
                == 404
            )
    issue.refresh_from_db()
    assert issue.status == "OPEN"
    assert foreign.runs.count() == 1


def test_timeout_after_claim_stops_task_before_finishing(approved):
    from data_discovery.controller import reconcile

    source, policy = approved
    attempt = attempt_for(source, policy)
    post(attempt, "unit", unit=row(match=True))
    attempt.deadline = timezone.now() - timedelta(seconds=1)
    attempt.save()
    binding = {
        "tenant": str(source.tenant_id),
        "cluster": "cluster",
        "definition": "approved",
        "digest": "pinned",
    }
    sfn, ecs = Mock(), Mock()
    sfn.describe_execution.return_value = {"status": "RUNNING"}
    ecs.list_tasks.return_value = {"taskArns": []}
    task = {
        "taskArn": attempt.task,
        "taskDefinitionArn": "approved",
        "startedBy": str(attempt.pk),
        "lastStatus": "RUNNING",
    }
    ecs.describe_tasks.return_value = {"tasks": [task]}
    with (
        patch("data_discovery.controller.may_manage_scan", return_value=True),
        patch("data_discovery.controller.approved_scope", return_value=source.scope),
    ):
        reconcile(source.binding, binding, sfn, ecs)
        sfn.stop_execution.assert_called_once_with(executionArn=attempt.execution)
        ecs.stop_task.assert_called_once_with(cluster="cluster", task=attempt.task)
        attempt.run.refresh_from_db()
        assert attempt.run.state == "RUNNING"
        sfn.describe_execution.return_value = {"status": "ABORTED"}
        task["lastStatus"] = "STOPPED"
        reconcile(source.binding, binding, sfn, ecs)
        attempt.run.refresh_from_db()
        assert attempt.run.state == "FAILED" and attempt.run.coverage == "PARTIAL"
        assert attempt.run.summary["selected"] == 1
        assert attempt.run.attempts.count() == 1
        sfn.start_execution.assert_not_called()


def test_manifest_and_unit_replays_must_be_identical(approved):
    source, policy = approved
    attempt = attempt_for(source, policy)
    post(attempt, "unit", unit=row())
    with pytest.raises(ValueError):
        post(attempt, "unit", unit=row(match=True))
    manifest = {"count": 1, "reason": "END"}
    for _ in range(2):
        post(attempt, "manifest", manifest=manifest)
    with pytest.raises(ValueError):
        post(attempt, "manifest", manifest={**manifest, "reason": "DENIED"})
    with pytest.raises(ValueError):
        post(attempt, "unit", unit={**row(), "locator": "f" * 64})
    assert complete(attempt).summary["selected"] == 1


@pytest.mark.parametrize(
    "reason,success,coverage",
    [
        ("END", False, "PARTIAL"),
        ("TIME_LIMIT", True, "PARTIAL"),
        ("BYTE_LIMIT", True, "PARTIAL"),
        ("THROTTLED", True, "PARTIAL"),
    ],
)
def test_incomplete_negative_verification_keeps_the_original_finding(
    approved, reason, success, coverage
):
    source, policy = approved
    original = attempt_for(source, policy)
    post(original, "unit", unit=row(match=True))
    complete(original)
    issue = policy.issues.get()
    retry = attempt_for(source, policy, issue)
    post(retry, "unit", unit=row())
    post(retry, "manifest", manifest={"count": 1, "reason": reason})
    retry.refresh_from_db()
    run = DiscoveryRun.objects.get(pk=retry.run_id)
    finish(run, retry, success)
    issue.refresh_from_db()
    assert run.coverage == coverage
    assert issue.status == "OPEN" and issue.last_run_id == original.run_id
    assert issue.events.filter(run=run, action="INCONCLUSIVE").exists()


def test_empty_verification_is_inconclusive_even_with_successful_exit(approved):
    source, policy = approved
    first = attempt_for(source, policy)
    post(first, "unit", unit=row(match=True))
    complete(first)
    issue = policy.issues.get()
    second = attempt_for(source, policy, issue)
    post(second, "manifest", manifest={"count": 0, "reason": "END"})
    second.refresh_from_db()
    finish(second.run, second, True)
    issue.refresh_from_db()
    assert issue.status == "OPEN"
    assert issue.events.filter(run=second.run, action="INCONCLUSIVE").exists()


def test_previous_detector_policy_requires_new_scan_revision(approved):
    from rest_framework.exceptions import ValidationError

    source, policy = approved
    assert policy.settings["profile"] == "uk-english-pilot-v2"
    policy.settings["profile"] = "uk-english-pilot-v1"
    policy.save()
    with pytest.raises(ValidationError):
        create_run(source, source.actor, str(uuid4()), policy, intent="scheduled")
    assert not source.runs.exists()
    fresh = create_policy(source, source.actor, policy.settings)
    current = create_run(source, source.actor, str(uuid4()), fresh)
    assert current.policy.settings["profile"] == "uk-english-pilot-v2"
    policy.refresh_from_db()
    assert policy.settings["profile"] == "uk-english-pilot-v1"


@pytest.mark.parametrize("fmt,size", [("csv", 7), ("json", 2), ("text", 0)])
def test_no_assessable_fields_never_resolve(approved, fmt, size):
    source, policy = approved
    initial = attempt_for(source, policy)
    post(initial, "unit", unit=row(match=True))
    complete(initial)
    issue = policy.issues.get()
    retry = attempt_for(source, policy, issue)
    post(retry, "unit", unit=dict(row(), format=fmt, fields=0, bytes=size))
    assert complete(retry).coverage == "NONE"
    issue.refresh_from_db()
    assert issue.status == "OPEN"
    assert issue.events.filter(run=retry.run, action="INCONCLUSIVE").exists()


@pytest.mark.parametrize(
    "unit",
    [
        dict(row("SAMPLED_OUT"), fields=0, bytes=0),
        dict(row(), timestamp=1),
        dict(row(match=True), fields=0),
        dict(row(), bytes=0),
        dict(row("DENIED"), fields=1),
    ],
)
def test_contradictory_unit_rejected(approved, unit):
    attempt = attempt_for(*approved)
    with pytest.raises(ValueError):
        post(attempt, "unit", unit=unit)
    assert not DiscoveryUnit.objects.filter(attempt=attempt).exists()


def test_persisted_mixed_full_scan_does_not_resolve(approved):
    source, policy = approved
    original = attempt_for(source, policy)
    post(original, "unit", unit=row(match=True))
    complete(original)
    issue = policy.issues.get()
    retry = attempt_for(source, policy, issue)
    post(retry, "unit", unit=row())
    invalid = dict(row("SAMPLED_OUT"), locator="f" * 64, bytes=0, fields=0)
    DiscoveryUnit.objects.create(
        tenant_id=source.tenant_id,
        attempt=retry,
        locator=invalid["locator"],
        result=invalid,
    )
    run = DiscoveryRun.objects.get(pk=retry.run_id)
    run.summary["selected"] = 2
    run.save()
    post(retry, "manifest", manifest={"count": 2, "reason": "END"})
    retry.refresh_from_db()
    finish(run, retry, True)
    issue.refresh_from_db()
    assert run.state == "FAILED" and run.coverage != "FULL"
    assert issue.status == "OPEN"


def test_log_units_require_half_open_window(approved):
    source, policy = approved
    source.scope = {"kind": "logs"}
    source.save()
    policy = create_policy(source, source.actor, policy.settings)
    attempt = attempt_for(source, policy)
    start, end = (attempt.run.context[k] for k in ("start", "end"))
    for stamp in (start - 1, end, end + 1):
        with pytest.raises(ValueError):
            post(
                attempt,
                "unit",
                unit=dict(row(), format="text", timestamp=stamp, ingestion=end),
            )
    post(
        attempt, "unit", unit=dict(row(), format="text", timestamp=start, ingestion=end)
    )
    assert complete(attempt).coverage == "FULL"


def test_discovery_requires_independent_grants(
    approved, authenticated_client, create_test_user, tenants_fixture
):
    import json

    from api.models import AgentPolicy, Membership, Role
    from data_discovery.access import ACTIONS, may_manage_scan
    from django.urls import reverse

    source, policy = approved
    tenant = source.tenant_id
    provider = source.resource.provider
    provider.connected = True
    provider.save()
    role = Role.objects.get(tenant_id=tenant, name="admin")
    other = Role.objects.get(tenant=tenants_fixture[1], name="admin")
    base = reverse("discovery-list")
    path = reverse("discovery-access")
    client = authenticated_client
    AgentPolicy.objects.filter(tenant_id=tenant).delete()
    assert client.get(base).status_code == 403
    assert client.get(path).json()["data"]["attributes"]["rights"] == []
    initial = AgentPolicy.objects.create(
        tenant_id=tenant, rules={"cost": {"enabled": True}}
    )
    assert client.get(base).status_code == 403

    def save(**updates):
        rules = {"enabled": True, **{key: [] for key in ACTIONS}, **updates}
        return client.post(
            path,
            json.dumps({"data": {"type": "discovery-sources", "attributes": rules}}),
            content_type="application/vnd.api+json",
        )

    ids = [str(role.pk)]
    assert save(read=[str(other.pk)]).status_code == 400
    assert save(scan=ids).status_code == 400
    saved = save(read=ids)
    assert saved.status_code == 200, saved.content
    initial.refresh_from_db()
    assert initial.rules == {"cost": {"enabled": True}}
    assert client.get(base).json()["data"][0]["id"] == str(source.pk)
    assert client.get(reverse("discovery-export")).status_code == 403
    assert client.get(f"{base}/{source.pk}/runs/{uuid4()}/units").status_code == 403
    assert client.post(f"{base}/{source.pk}/run").status_code == 403
    assert not may_manage_scan(tenant, create_test_user.id, provider)
    assert save(read=ids, scan=ids, export=ids).status_code == 200
    assert client.get(reverse("discovery-export")).status_code == 200
    assert may_manage_scan(tenant, create_test_user.id, provider)
    assert not may_manage_scan(tenant, create_test_user.id, provider, "validate")
    assert not may_manage_scan(tenant, create_test_user.id, provider, "scheduled")
    role.unlimited_visibility = False
    role.save()
    assert not client.get(base).json()["data"]
    assert not may_manage_scan(tenant, create_test_user.id, provider)
    role.unlimited_visibility = True
    role.save()
    create_test_user.is_active = False
    create_test_user.save()
    assert not may_manage_scan(tenant, create_test_user.id, provider)
    create_test_user.is_active = True
    create_test_user.save()
    Membership.objects.filter(user=create_test_user, tenant_id=tenant).delete()
    assert not may_manage_scan(tenant, create_test_user.id, provider)
    assert client.get(base).status_code in (401, 403)


def test_freeze_and_hold_block_cascades(approved, monkeypatch):
    from api.models import AgentPolicy
    from architecture_evidence import agent_lifecycle as life
    from django.db import transaction
    from django.db.models.deletion import ProtectedError

    source, policy = approved
    tenant = source.tenant_id
    assert not life.deletion_ready(tenant)
    queued = create_run(source, source.actor, str(uuid4()), policy)
    AgentPolicy.objects.filter(tenant_id=tenant).delete()
    assert not life.deletion_ready(tenant)
    with pytest.raises(ProtectedError), transaction.atomic():
        source.resource.delete()
    life.freeze(tenant)
    life.freeze(tenant)
    from rest_framework.exceptions import PermissionDenied

    with pytest.raises(PermissionDenied):
        create_run(source, source.actor, str(uuid4()), intent="validate")
    source.refresh_from_db()
    queued.refresh_from_db()
    assert not source.enabled and not source.validated and not source.schedule
    assert queued.state == "CANCELLED" and queued.finished
    AgentPolicy.objects.filter(tenant_id=tenant).update(
        frozen_at=timezone.now() - timedelta(hours=2)
    )
    clean = Mock()
    configure(monkeypatch, source, hold=True)
    with pytest.raises(life.PendingCleanup):
        life.purge(tenant, clean)
    clean.assert_not_called()
    configure(monkeypatch, source, hold=False)
    source.grant_pending = True
    source.save()
    with pytest.raises(life.PendingCleanup):
        life.purge(tenant, clean)
    clean.assert_not_called()
    source.grant_pending = False
    source.save()
    life.purge(tenant, clean)
    assert (
        life.deletion_ready(tenant)
        and not DiscoverySource.objects.filter(pk=source.pk).exists()
    )


def test_freeze_during_verification_requires_confirmed_stop(approved):
    from api.models import AgentPolicy
    from architecture_evidence import agent_lifecycle as life
    from data_discovery.controller import reconcile

    source, policy = approved
    original = attempt_for(source, policy)
    post(original, "unit", unit=row(match=True))
    complete(original)
    issue = policy.issues.get()
    attempt = attempt_for(source, policy, issue)
    post(attempt, "unit", unit=row())
    post(attempt, "manifest", manifest={"count": 1, "reason": "END"})
    tenant = source.tenant_id
    runtime = {
        "cluster": "cluster",
        "definition": "definition",
        "region": "eu-west-2",
        "digest": "digest",
    }
    DiscoveryAttempt.objects.filter(pk=attempt.pk).update(runtime=runtime)
    life.freeze(tenant)
    AgentPolicy.objects.filter(tenant_id=tenant).update(
        frozen_at=timezone.now() - timedelta(hours=2)
    )
    attempt.run.refresh_from_db()
    assert attempt.run.state == "CANCEL_REQUESTED"
    with pytest.raises(ValueError):
        post(attempt, "check")
    sfn, ecs = Mock(), Mock()
    sfn.describe_execution.return_value = {"status": "SUCCEEDED"}
    ecs.list_tasks.return_value = {"taskArns": []}
    ecs.describe_tasks.return_value = {"tasks": [], "failures": [{"reason": "MISSING"}]}
    binding = {**runtime, "tenant": str(tenant), "drain": True}
    reconcile(source.binding, binding, sfn, ecs)
    with pytest.raises(life.PendingCleanup):
        life.purge(tenant, Mock())
    ecs.describe_tasks.return_value = {
        "tasks": [
            {
                "taskArn": attempt.task,
                "lastStatus": "STOPPED",
                "startedBy": str(attempt.pk),
                "taskDefinitionArn": "definition",
            }
        ]
    }
    reconcile(source.binding, binding, sfn, ecs)
    attempt.run.refresh_from_db()
    issue.refresh_from_db()
    assert attempt.run.state == "CANCELLED" and issue.status == "OPEN"
    # The original request stays in the audit trail. No verdict was published.
    assert list(
        issue.events.filter(run=attempt.run).values_list("action", flat=True)
    ) == ["REQUESTED"]
    assert attempt.run.summary["reason"] == "ACCESS_REVOKED"
    assert "matches" not in attempt.run.summary
    sfn.start_execution.assert_not_called()
    life.purge(tenant, Mock())
    assert life.deletion_ready(tenant)


def test_sampling_requires_deterministic_skips_and_never_claims_full(approved):
    source, policy = approved
    sampled = create_policy(source, source.actor, {**policy.settings, "mode": "sample"})
    attempt = attempt_for(source, sampled)
    with pytest.raises(ValueError):
        post(attempt, "unit", unit=row())
    post(attempt, "unit", unit=dict(row("SAMPLED_OUT"), bytes=0, fields=0))
    post(attempt, "unit", unit=dict(row(), locator="0" * 64))
    post(attempt, "manifest", manifest={"count": 2, "reason": "END"})
    attempt.refresh_from_db()
    finish(attempt.run, attempt, True)
    assert attempt.run.coverage == "SAMPLED"


def test_recovery_without_binding_is_scoped_stop_only(approved):
    from django.core.management import call_command
    from django.core.management.base import CommandError

    source, policy = approved
    source.grant_pending = True
    source.save()
    attempt = attempt_for(source, policy)
    args = [
        "--tenant",
        str(source.tenant_id),
        "--binding",
        str(source.binding),
        "--apply",
    ]
    call_command("discovery", "retire", *args)
    with pytest.raises(CommandError):
        call_command("discovery", "confirm-revoked", *args)
    with pytest.raises(CommandError, match="Restore"):
        call_command("discovery", "drain", *args)
    runtime = {
        "cluster": "cluster",
        "definition": "definition",
        "region": "eu-west-2",
        "digest": "digest",
    }
    attempt.runtime = runtime
    attempt.save()
    sfn, ecs = Mock(), Mock()
    sfn.describe_execution.return_value = {"status": "ABORTED"}
    ecs.list_tasks.return_value = {"taskArns": []}
    ecs.describe_tasks.return_value = {
        "tasks": [
            {
                "taskArn": attempt.task,
                "lastStatus": "STOPPED",
                "startedBy": str(attempt.pk),
                "taskDefinitionArn": "definition",
            }
        ]
    }
    with patch(
        "api.management.commands.discovery.boto3.client", side_effect=[sfn, ecs]
    ):
        call_command("discovery", "drain", *args)
    sfn.start_execution.assert_not_called()
    attempt.refresh_from_db()
    assert attempt.state == "CANCELLED"
    call_command("discovery", "confirm-revoked", *args)
    source.refresh_from_db()
    assert not source.enabled and not source.grant_pending


def test_permissions_cannot_be_combined_across_roles(approved, create_test_user):
    from api.models import AgentPolicy, Role, UserRoleRelationship
    from api.rbac.permissions import get_role
    from data_discovery.access import may_manage_scan
    from rest_framework.exceptions import PermissionDenied

    source, policy = approved
    tenant = source.tenant_id
    extra = Role.objects.create(
        tenant_id=tenant, name="Second", manage_scans=True, unlimited_visibility=True
    )
    UserRoleRelationship.objects.create(
        tenant_id=tenant, user=create_test_user, role=extra
    )
    primary = get_role(create_test_user, str(tenant))
    other = Role.objects.filter(tenant_id=tenant).exclude(pk=primary.pk).get()
    primary.manage_scans = False
    primary.save()
    grants = AgentPolicy.objects.get(tenant_id=tenant)
    grants.discovery = {
        "enabled": True,
        "read": [str(primary.pk), str(other.pk)],
        "scan": [str(other.pk)],
    }
    grants.save()
    assert not may_manage_scan(tenant, create_test_user.pk, source.resource.provider)
    with pytest.raises(PermissionDenied):
        create_run(source, create_test_user.pk, str(uuid4()), policy)
    assert not source.runs.exists()


def test_freeze_between_planning_and_launch(approved):
    from architecture_evidence.agent_lifecycle import freeze
    from botocore.exceptions import ClientError
    from data_discovery.controller import reconcile

    source, policy = approved
    run = create_run(source, source.actor, str(uuid4()), policy)
    sfn, ecs = Mock(), Mock()
    runtime = {
        "cluster": "cluster",
        "definition": "definition",
        "region": "eu-west-2",
        "digest": "digest",
    }
    binding = {
        **runtime,
        "tenant": str(source.tenant_id),
        "machine": "machine",
        "worker_key": "not-stored",
    }

    def stop_before_launch(**kwargs):
        freeze(source.tenant_id)
        raise ClientError(
            {"Error": {"Code": "ExecutionDoesNotExist"}}, "DescribeExecution"
        )

    sfn.describe_execution.side_effect = stop_before_launch
    with patch("data_discovery.controller.approved_scope", return_value=source.scope):
        reconcile(source.binding, binding, sfn, ecs)
    run.refresh_from_db()
    assert run.state == "CANCEL_REQUESTED"
    assert run.attempts.get().runtime == runtime
    sfn.start_execution.assert_not_called()


def test_callback_detects_membership_loss(approved, create_test_user):
    from api.models import Membership

    source, policy = approved
    attempt = attempt_for(source, policy)
    msg = {
        "run": attempt.run_id,
        "attempt": attempt.id,
        "task": attempt.task,
        "op": "check",
    }
    binding = {"cluster": "arn:aws:ecs:eu-west-2:111111111111:cluster/one"}
    assert submit(source, binding, msg) == {}
    Membership.objects.filter(
        tenant_id=source.tenant_id, user=create_test_user
    ).delete()
    with pytest.raises(ValueError):
        submit(source, binding, msg)
    with pytest.raises(ValueError):
        scheduled(
            source,
            {"schedule": "test"},
            {"arn": "test", "time": timezone.now().isoformat()},
        )
