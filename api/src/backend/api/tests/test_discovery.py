from datetime import timedelta
from unittest.mock import patch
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
from data_discovery.service import context, create_policy, create_run, finish, review
from data_discovery.workload import scheduled, submit
from django.db import connection
from django.utils import timezone

pytestmark = pytest.mark.django_db


def test_idempotency_and_visibility(resources_fixture):
    asset = resources_fixture[0]
    actor = uuid4()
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
def approved(resources_fixture):
    asset = resources_fixture[0]
    actor = uuid4()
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


def post(attempt, op, **payload):
    return submit(
        attempt.run.source,
        {"cluster": "arn:aws:ecs:eu-west-2:111111111111:cluster/one"},
        dict(
            run=attempt.run.pk, attempt=attempt.pk, task=attempt.task, op=op, **payload
        ),
    )


def row(outcome="FULL", match=False):
    return {
        "locator": "b" * 64,
        "version": "c" * 64,
        "bytes": 10,
        "format": "csv",
        "outcome": outcome,
        "fields": 1,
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

    def deliver(key):
        stamp = str(int(time.time()))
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
    ):
        assert deliver(uuid4().hex).status_code == 403
        assert deliver(b["worker_key"]).status_code == 200
        assert deliver(b["worker_key"]).status_code == 200
        assert DiscoveryUnit.objects.filter(attempt=a).count() == 1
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
    post(first, "unit", unit=row(match=True))
    initial = complete(first)
    assert initial.context["end"] == int(end.timestamp() * 1000)
    assert initial.context["end"] - initial.context["start"] == 3600000
    again = attempt_for(source, policy, DiscoveryFinding.objects.get(policy=policy))
    assert again.run.context["start"] == initial.context["start"]


def test_controller_round_trip(approved, authenticated_client):
    from unittest.mock import Mock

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
