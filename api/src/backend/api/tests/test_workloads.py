"""Deployed workload behaviour through the same routes used by the UI."""

import json
from uuid import uuid4

import pytest
from api.tests.test_architecture_snapshots import payload_for
from architecture_evidence.storage import publish_snapshot
from django.urls import reverse

pytestmark = pytest.mark.django_db


@pytest.fixture
def deployed(scans_fixture):
    scan = scans_fixture[0]
    scan.provider.connected = True
    scan.provider.save(update_fields=["connected"])
    snapshot = payload_for(scan)
    snapshot["resources"][0]["workloadGroups"] = [
        "application-" + "a" * 64,
        "stack-" + "f" * 64,
    ]
    return scan, snapshot


def listing(client):
    response = client.get(reverse("workload-list"))
    assert response.status_code == 200, response.content
    return response.json()["data"]


inventory_cases = pytest.mark.parametrize(
    "service,kind,native,inventory_service,resource_type,inventory_uid",
    [
        (
            "lambda",
            "function",
            "arn:aws:lambda:eu-west-2:{account}:function:orders",
            "awslambda",
            "AwsLambdaFunction",
            None,
        ),
        (
            "events",
            "event-bus",
            "arn:aws:events:eu-west-2:{account}:event-bus/orders",
            "eventbridge",
            "AwsEventsEventbus",
            None,
        ),
        (
            "apigateway",
            "rest-api",
            "orders1234",
            "apigateway",
            "AwsApiGatewayRestApi",
            "arn:aws:apigateway:eu-west-2::/restapis/orders1234",
        ),
        (
            "apigatewayv2",
            "http-api",
            "orders1234",
            "apigatewayv2",
            "AwsApiGatewayV2Api",
            "arn:aws:apigateway:eu-west-2::apis/orders1234",
        ),
        (
            "apigatewayv2",
            "http-api",
            "orders1234",
            "apigatewayv2",
            "AwsApiGatewayV2Api",
            "arn:aws:apigateway:eu-west-2::/apis/orders1234",
        ),
    ],
)


def _inventory_asset(scan, uid, service, resource_type, region):
    from api.models import Resource, ResourceScanSummary

    asset = Resource.objects.create(
        tenant_id=scan.tenant_id,
        provider=scan.provider,
        uid=uid,
        service=service,
        type=resource_type,
        region=region,
        name="orders",
    )
    ResourceScanSummary.objects.create(
        tenant_id=scan.tenant_id,
        scan_id=scan.id,
        resource_id=asset.id,
        service=service,
        resource_type=resource_type,
        region=asset.region,
    )
    return asset


@inventory_cases
def test_security_finding_uses_inventory_identity(
    authenticated_client,
    deployed,
    service,
    kind,
    native,
    inventory_service,
    resource_type,
    inventory_uid,
):
    from api.db_utils import rls_transaction
    from api.models import Finding

    scan, payload = deployed
    node = payload["resources"][0]
    native = native.format(account=scan.provider.uid)
    if service not in payload["source"]["services"]:
        payload["source"]["services"].append(service)
    node.update(service=service, kind=kind, nativeId=native)
    asset = _inventory_asset(
        scan, inventory_uid or native, inventory_service, resource_type, node["region"]
    )
    finding = Finding.objects.create(
        tenant_id=scan.tenant_id,
        scan=scan,
        uid="orders-access",
        check_id="public_access",
        check_metadata={},
        severity="medium",
        impact="medium",
        status="FAIL",
    )
    finding.resources.add(asset, through_defaults={"tenant_id": scan.tenant_id})
    snapshot = publish_snapshot(scan.tenant_id, scan.id, payload)

    with rls_transaction(scan.tenant_id):
        nodes = snapshot.workloadindex.graph["nodes"].values()
        assert len(nodes) == 2
        assert sum(n["resource"] == str(asset.id) for n in nodes) == 1
    (item,) = listing(authenticated_client)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})
    view = authenticated_client.get(path).json()["data"]["attributes"]["view"]
    target = next(n for n in view["nodes"] if n["service"] == service)
    assert target["resource"] == str(asset.pk)
    assert not target["securityGap"]
    assert [f["id"] for f in target["findings"]] == [str(finding.id)]
    assert (view["issues"], view["possible"]) == (1, 0)


def test_saved_index_recovers_http_api_binding_and_frozen_tags(deployed):
    from api.db_utils import rls_transaction
    from api.models import Resource, WorkloadIndex
    from architecture_evidence.workload_index import identity
    from architecture_evidence.workloads import Catalogue

    scan, payload = deployed
    tenant = scan.tenant_id
    payload["source"]["services"].append("apigatewayv2")
    node = payload["resources"][0]
    node.update(service="apigatewayv2", kind="http-api", nativeId="orders1234")
    asset = Resource.objects.create(
        tenant_id=tenant,
        provider=scan.provider,
        region=node["region"],
        uid="arn:aws:apigateway:eu-west-2::apis/orders1234",
        service="apigatewayv2",
        type="AwsApiGatewayV2Api",
        name="orders",
    )
    snapshot = publish_snapshot(tenant, scan.id, payload)
    with rls_transaction(tenant):
        # Old indexes stored the routed API and its ARN inventory row separately.
        graph = snapshot.workloadindex.graph
        graph.pop("bindingVersion", None)
        api = next(n for n in graph["nodes"].values() if n["service"] == asset.service)
        alias = identity(
            tenant, scan.provider.uid, asset.service, asset.region, asset.uid
        )
        graph["nodes"][alias] = dict(
            api,
            key=alias,
            native=asset.uid,
            kind=asset.type,
            environment="Production",
            groups=["application-orders"],
            labels={"application-orders": "Orders"},
        )
        api.update(resource=None, name="orders1234", groups=[], labels={})
        WorkloadIndex.objects.filter(snapshot=snapshot).delete()
        index = WorkloadIndex.objects.create(
            tenant_id=tenant, snapshot=snapshot, graph=graph
        )
        for at in (None, snapshot.inserted_at):
            cat = Catalogue(tenant, [scan.provider_id], at)
            recovered = cat.nodes[api["key"]]
            assert recovered["resource"] == str(asset.pk)
            assert alias not in cat.nodes
            assert recovered["environment"] == "Production"
            assert recovered["labels"] == {"application-orders": "Orders"}
            assert any(e["source"] == api["key"] for e in cat.edges)
        index.refresh_from_db()
        assert index.graph == graph


def test_conflicting_http_api_arns_do_not_inherit_an_older_binding(
    deployed, authenticated_client
):
    from api.models import Resource, Scan
    from django.utils import timezone

    scan, payload = deployed
    tenant = scan.tenant_id
    payload["source"]["services"].append("apigatewayv2")
    payload["resources"][0].update(
        service="apigatewayv2", kind="http-api", nativeId="orders1234"
    )

    def add_resource(path):
        return Resource.objects.create(
            tenant_id=tenant,
            provider=scan.provider,
            region="eu-west-2",
            uid=f"arn:aws:apigateway:eu-west-2::{path}/orders1234",
            service="apigatewayv2",
            type="AwsApiGatewayV2Api",
            name="orders",
        )

    def selected(path):
        view = authenticated_client.get(path).json()["data"]["attributes"]["view"]
        return next(n for n in view["nodes"] if n["service"] == "apigatewayv2")

    original = add_resource("apis")
    publish_snapshot(tenant, scan.id, payload)
    (item,) = listing(authenticated_client)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})
    assert selected(path)["resource"] == str(original.id)

    add_resource("/apis")
    later = Scan.objects.create(
        tenant_id=tenant,
        provider=scan.provider,
        trigger="manual",
        state="completed",
        completed_at=timezone.now(),
    )
    payload["source"]["scanId"] = str(later.pk)
    publish_snapshot(tenant, later.id, payload)
    assert selected(path)["resource"] is None


@pytest.mark.parametrize(
    "mismatch", ["provider", "region", "type", "service", "path", "partition"]
)
def test_rest_api_binding_requires_exact_inventory_match(
    deployed, aws_provider_pair, mismatch
):
    from api.db_utils import rls_transaction
    from api.models import Resource

    scan, payload = deployed
    node = payload["resources"][0]
    node.update(service="apigateway", kind="rest-api", nativeId="orders1234")
    uid = "arn:aws:apigateway:eu-west-2::/restapis/orders1234"
    overrides = {
        "provider": {"provider": aws_provider_pair[1]},
        "region": {"region": "eu-west-1"},
        "type": {"type": "AwsApiGatewayStage"},
        "service": {"service": "apigatewayv2"},
        "path": {"uid": uid + "/stages/orders1234"},
        "partition": {"uid": uid.replace("arn:aws:", "arn:aws-cn:")},
    }
    attributes = {
        "tenant_id": scan.tenant_id,
        "provider": scan.provider,
        "region": node["region"],
        "uid": uid,
        "service": "apigateway",
        "type": "AwsApiGatewayRestApi",
        "name": "orders1234",
    }
    Resource.objects.create(**(attributes | overrides[mismatch]))
    snapshot = publish_snapshot(scan.tenant_id, scan.id, payload)
    with rls_transaction(scan.tenant_id):
        nodes = snapshot.workloadindex.graph["nodes"].values()
        api = next(n for n in nodes if n["service"] == "apigateway")
        assert api["resource"] is None


def test_partial_scan_unifies_inventory_lambda_with_retained_route(deployed):
    from api.db_utils import rls_transaction
    from api.models import Resource, ResourceScanSummary, ResourceTag, Scan
    from architecture_evidence.workloads import Catalogue
    from django.utils import timezone

    scan, payload = deployed
    tenant = scan.tenant_id
    uid = f"arn:aws:lambda:eu-west-2:{scan.provider.uid}:function:orders"
    payload["source"]["services"].append("lambda")
    payload["resources"][0].update(service="lambda", kind="function", nativeId=uid)
    asset = Resource.objects.create(
        tenant_id=tenant,
        provider=scan.provider,
        uid=uid,
        name="orders",
        service="awslambda",
        type="AwsLambdaFunction",
        region="eu-west-2",
    )
    publish_snapshot(tenant, scan.id, payload)
    later = Scan.objects.create(
        tenant_id=tenant,
        provider=scan.provider,
        trigger="manual",
        state="completed",
        completed_at=timezone.now(),
    )
    tag = ResourceTag.objects.create(tenant_id=tenant, key="Application", value="Shop")
    asset.tags.add(tag, through_defaults={"tenant_id": tenant})
    ResourceScanSummary.objects.create(
        tenant_id=tenant,
        scan_id=later.id,
        resource_id=asset.id,
        service=asset.service,
        resource_type=asset.type,
        region=asset.region,
    )
    payload["source"].update(scanId=str(later.pk), mode="full")
    payload.update(resources=[], relationships=[], evidence=[])
    payload["coverage"][0].update(status="denied")
    payload["coverage"][0].pop("count")
    publish_snapshot(tenant, later.id, payload)
    with rls_transaction(tenant):
        cat = Catalogue(tenant, [scan.provider_id])
        (function,) = [n for n in cat.nodes.values() if n["resource"] == str(asset.pk)]
        assert function["service"] == "lambda"
        assert function["uncertain"]
        assert "Shop" in function["labels"].values()
        assert len(function["groups"]) == 3
        assert any(e["source"] == function["key"] for e in cat.edges)


@inventory_cases
def test_manual_add_survives_routed_inventory_match(
    authenticated_client,
    deployed,
    service,
    kind,
    native,
    inventory_service,
    resource_type,
    inventory_uid,
):
    from architecture_evidence.workload_index import identity

    scan, payload = deployed
    node = payload["resources"][1]
    native = native.format(account=scan.provider.uid)
    asset = _inventory_asset(
        scan, inventory_uid or native, inventory_service, resource_type, node["region"]
    )
    publish_snapshot(scan.tenant_id, scan.id, payload)
    (item,) = listing(authenticated_client)
    alias = identity(
        scan.tenant_id, scan.provider.uid, asset.service, asset.region, asset.uid
    )
    response = command(authenticated_client, item, "add", selection=[alias])
    assert response.status_code == 200, response.content

    # The next snapshot links the same asset directly to a routed node.
    if service not in payload["source"]["services"]:
        payload["source"]["services"].append(service)
    node.update(service=service, kind=kind, nativeId=native)
    publish_snapshot(scan.tenant_id, scan.id, payload)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})
    view = authenticated_client.get(path).json()["data"]["attributes"]["view"]
    (matched,) = [n for n in view["nodes"] if n["resource"] == str(asset.pk)]
    assert matched["membership"] == "confirmed"


def test_replay_preserves_membership_and_identity(authenticated_client, deployed):
    scan, payload = deployed
    publish_snapshot(scan.tenant_id, scan.id, payload)
    (initial,) = listing(authenticated_client)
    (env,) = initial["attributes"]["environments"]
    assert env["confirmed"] == 1 and env["suggested"] == 1
    payload["resources"].reverse()
    publish_snapshot(scan.tenant_id, scan.id, payload)
    (current,) = listing(authenticated_client)
    assert current["id"] == initial["id"]
    assert current["attributes"]["environments"][0]["key"] == env["key"]


def test_forbidden_or_unknown_workload_is_absent(
    authenticated_client,
    deployed,
    authenticated_client_for_tenant_factory,
    create_test_user,
    tenants_fixture,
):
    scan, payload = deployed
    saved = publish_snapshot(scan.tenant_id, scan.id, payload)
    (item,) = listing(authenticated_client)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})
    assert authenticated_client.get(path).status_code == 200
    params = {
        "filter[environment]": item["attributes"]["environments"][0]["key"],
        "filter[at]": saved.inserted_at.isoformat(),
    }
    other = authenticated_client_for_tenant_factory(
        create_test_user, tenants_fixture[1]
    )
    assert other.get(path, params).status_code == 404
    scan.provider.connected = False
    scan.provider.save(update_fields=["connected"])
    assert listing(authenticated_client) == []
    assert authenticated_client.get(path).status_code == 404
    assert authenticated_client.get(path, params).status_code == 404
    assert (
        authenticated_client.get(
            reverse("workload-detail", kwargs={"pk": uuid4()})
        ).status_code
        == 404
    )


def command(client, item, action, **extra):
    env = item["attributes"]["environments"][0]
    return client.post(
        reverse("workload-edit", kwargs={"pk": item["id"]}),
        json.dumps(
            {
                "data": {
                    "type": "workloads",
                    "attributes": {
                        "action": action,
                        "key": env["key"],
                        "revision_id": env["revision"],
                        **extra,
                    },
                }
            }
        ),
        content_type="application/vnd.api+json",
    )


def test_dismiss_requires_explicit_suggestions(authenticated_client, deployed):
    scan, payload = deployed
    publish_snapshot(scan.tenant_id, scan.id, payload)
    client = authenticated_client
    (item,) = listing(client)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})
    view = client.get(path).json()["data"]["attributes"]["view"]
    assert view["confirmed"] == view["suggested"] == 1
    for selection in ([], [node["key"] for node in view["nodes"]]):
        assert command(client, item, "dismiss", selection=selection).status_code == 400
    assert listing(client) == [item]


def test_decisions_are_versioned(authenticated_client, deployed):
    scan, payload = deployed
    publish_snapshot(scan.tenant_id, scan.id, payload)
    client = authenticated_client
    (item,) = listing(client)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})
    view = client.get(path).json()["data"]["attributes"]["view"]
    node = next(n for n in view["nodes"] if n["membership"] == "suggested")
    reply = command(client, item, "dismiss", selection=[node["key"]])
    assert reply.status_code == 200, reply.content
    assert command(client, item, "confirm").status_code == 409
    assert client.get(path).json()["data"]["attributes"]["view"]["suggested"] == 0
    old = client.get(path, {"filter[at]": view["history"][0]["at"]})
    assert old.json()["data"]["attributes"]["view"]["suggested"] == 1
    payload["relationships"][0]["qualifier"] = "queue/new-route"
    publish_snapshot(scan.tenant_id, scan.id, payload)
    refreshed = client.get(path).json()["data"]["attributes"]["view"]
    assert refreshed["review"] == 1 and refreshed["suggested"] == 1


def test_layout_is_private_and_reusable(authenticated_client, deployed, monkeypatch):
    from unittest.mock import patch

    from api.db_utils import rls_transaction
    from architecture_evidence.workload_layout import layout_input
    from architecture_evidence.workloads import Catalogue

    scan, payload = deployed
    publish_snapshot(scan.tenant_id, scan.id, payload)
    (item,) = listing(authenticated_client)
    env = item["attributes"]["environments"][0]
    with rls_transaction(scan.tenant_id):
        cat = Catalogue(scan.tenant_id, [scan.provider_id])
        graph = layout_input(cat, env["key"])
        assert scan.provider.uid not in json.dumps(graph["input"])
        assert "nativeId" not in json.dumps(graph["input"])
    path = reverse("workload-layout", kwargs={"pk": item["id"]})
    data = {
        "data": {
            "type": "workloads",
            "attributes": {"key": env["key"], "revision_id": env["revision"]},
        }
    }

    def post():
        return authenticated_client.post(
            path, json.dumps(data), content_type="application/vnd.api+json"
        )

    assert post().json()["data"]["attributes"]["view"]["state"] == "disabled"
    monkeypatch.setenv(
        "OSTYA_WORKLOAD_ARCHITECT_TENANTS", json.dumps({str(scan.tenant_id): 2})
    )
    with patch("architecture_evidence.workload_layout.generate_workload_layout.delay"):
        for _ in range(2):
            assert post().json()["data"]["attributes"]["view"]["state"] == "queued"
    from api.models import WorkloadLayout

    with rls_transaction(scan.tenant_id):
        assert WorkloadLayout.objects.filter(tenant_id=scan.tenant_id).count() == 1


@pytest.fixture
def bucket_workload(authenticated_client, deployed):
    from types import SimpleNamespace

    from api.models import (
        AgentPolicy,
        DiscoveryRun,
        DiscoverySource,
        Finding,
        Resource,
        Role,
        Scan,
    )
    from django.utils import timezone

    scan, payload = deployed
    tenant = scan.tenant_id
    payload["source"]["services"].append("s3")
    bucket = payload["resources"][1]
    bucket.update(nativeId="arn:aws:s3:::reports", service="s3", kind="bucket")
    asset = Resource.objects.create(
        provider=scan.provider,
        tenant_id=tenant,
        name="Reports",
        region=bucket["region"],
        service="s3",
        type="bucket",
        uid=bucket["nativeId"],
    )

    def assessment(scan, status):
        record = Finding.objects.create(
            tenant_id=tenant,
            scan=scan,
            uid="bucket-check",
            check_id="bucket_policy",
            check_metadata={"checktitle": "Bucket policy"},
            severity="critical",
            impact="critical",
            status=status,
        )
        record.resources.add(asset, through_defaults={"tenant_id": tenant})

    assessment(scan, "FAIL")
    source = DiscoverySource.objects.create(
        tenant_id=tenant,
        resource=asset,
        binding=uuid4(),
        scope={"kind": "s3", "label": "Monthly reports", "authority": "hidden"},
    )
    saved = publish_snapshot(tenant, scan.id, payload)
    run = DiscoveryRun.objects.create(
        tenant_id=tenant,
        actor=uuid4(),
        source=source,
        key="sample",
        intent="scan",
        state="COMPLETED",
        coverage="SAMPLED",
        finished=timezone.now(),
        summary={"selected": 40, "matches": {"EMAIL_ADDRESS": 18}},
    )
    role = Role.objects.get(tenant_id=tenant, name="admin")
    read = {"enabled": True, "read": [str(role.pk)]}
    policy, _ = AgentPolicy.objects.update_or_create(
        tenant_id=tenant, defaults={"discovery": read}
    )
    (item,) = listing(authenticated_client)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})

    def view(params=None):
        response = authenticated_client.get(path, params or {})
        assert response.status_code == 200, response.content
        assert b"hidden" not in response.content
        return response.json()["data"]["attributes"]["view"]

    def bucket_node(detail):
        return next(n for n in detail["nodes"] if n["resource"] == str(asset.pk))

    def recheck(status):
        check = Scan.objects.create(
            tenant_id=tenant,
            provider=scan.provider,
            trigger="manual",
            state="completed",
            completed_at=timezone.now(),
        )
        assessment(check, status)

    return SimpleNamespace(
        path=path,
        view=view,
        bucket=bucket_node,
        recheck=recheck,
        policy=policy,
        run=run,
        snapshot_at={"filter[at]": saved.inserted_at.isoformat()},
    )


def test_supabase_overlay_does_not_replace_aws_evidence(bucket_workload):
    from api.models import DiscoveryRun, DiscoverySource
    from django.utils import timezone

    workload = bucket_workload
    before = workload.view()
    anchor = workload.run.source
    source = DiscoverySource.objects.create(
        tenant_id=anchor.tenant_id,
        resource=anchor.resource,
        binding=uuid4(),
        validated=True,
        scope={
            "kind": "supabase",
            "name": "shop.notes",
            "project": "abcdefghijklmnopqrst",
            "account": "Shop",
            "selection": "note",
        },
    )
    DiscoveryRun.objects.create(
        tenant_id=anchor.tenant_id,
        source=source,
        actor=uuid4(),
        key="test",
        intent="scan",
        state="COMPLETED",
        coverage="FULL",
        finished=timezone.now(),
        summary={"selected": 1, "matches": {"UK_POSTCODE": 1}},
    )
    current = workload.view()
    assert current["revision"] == before["revision"]
    assert (
        workload.bucket(current)["inspections"]
        == workload.bucket(before)["inspections"]
    )
    node = next(
        n
        for n in current["nodes"]
        if n["service"] == "supabase" and n["kind"] == "table"
    )
    assert node["inspections"][0]["categories"] == ["UK_POSTCODE"]
    assert not any(
        n["service"] == "supabase" for n in workload.view(workload.snapshot_at)["nodes"]
    )
    workload.policy.discovery = {}
    workload.policy.save()
    assert not any(n["service"] == "supabase" for n in workload.view()["nodes"])


def test_bucket_combines_security_and_discovery_and_recheck_preserves_history(
    bucket_workload,
):
    workload = bucket_workload
    assert workload.view()["possible"] == 1
    workload.recheck("PASS")
    current = workload.view()
    assert current["possible"] == 0
    assert workload.bucket(current)["inspections"][0]["categories"] == ["EMAIL_ADDRESS"]
    assert workload.view(workload.snapshot_at)["possible"] == 1


def test_results_require_membership_when_published(bucket_workload, deployed):
    from api.models import DiscoveryRun, DiscoverySource
    from django.utils import timezone

    scan, payload = deployed
    workload = bucket_workload
    anchor = workload.run.source
    disconnected = publish_snapshot(
        scan.tenant_id, scan.pk, {**payload, "relationships": []}
    )
    workload.recheck("PASS")
    source = DiscoverySource.objects.create(
        tenant_id=anchor.tenant_id,
        resource=anchor.resource,
        binding=uuid4(),
        scope={
            "kind": "supabase",
            "name": "shop.notes",
            "project": "shop",
            "account": "Test",
        },
    )
    DiscoveryRun.objects.create(
        tenant_id=anchor.tenant_id,
        source=source,
        actor=uuid4(),
        key="notes",
        intent="scan",
        state="COMPLETED",
        coverage="FULL",
        finished=timezone.now(),
    )
    payload["relationships"][0]["qualifier"] = "queue/restored"
    restored = publish_snapshot(scan.tenant_id, scan.pk, payload)
    current = workload.view()
    assert [h["at"] for h in current["history"]] == [
        restored.inserted_at.isoformat(),
        disconnected.inserted_at.isoformat(),
        workload.run.finished.isoformat(),
        workload.snapshot_at["filter[at]"],
    ]
    assert (
        workload.view({"filter[at]": restored.inserted_at.isoformat()})["possible"] == 0
    )
    assert (
        len(
            workload.view({"filter[at]": disconnected.inserted_at.isoformat()})["nodes"]
        )
        == 1
    )


@pytest.mark.parametrize(
    "revocation", [{"read": []}, {"enabled": False}], ids=["role", "organisation"]
)
def test_workload_discovery_requires_current_read_grant_even_for_history(
    authenticated_client, bucket_workload, revocation
):
    workload = bucket_workload
    policy = workload.policy
    read = policy.discovery
    discovery_at = {"filter[at]": workload.run.finished.isoformat()}
    workload.recheck("FAIL")
    security_at = {
        "filter[at]": next(
            h["at"]
            for h in workload.view()["history"]
            if h["reason"] == "Security checks"
        )
    }
    assert workload.bucket(workload.view(security_at))["inspections"]
    assert workload.bucket(workload.view(discovery_at))["inspections"][0]["run"] == str(
        workload.run.pk
    )

    policy.discovery = {**read, **revocation}
    policy.save(update_fields=["discovery"])
    latest = workload.view()
    assert all(h["reason"] != "Data Discovery" for h in latest["history"])
    assert authenticated_client.get(workload.path, discovery_at).status_code == 404
    for detail in (latest, workload.view(security_at)):
        assert detail["discoveryRead"] is False
        node = workload.bucket(detail)
        assert node["inspections"] == []
        assert node["findings"][0]["check"] == "bucket_policy"

    policy.discovery = read
    policy.save(update_fields=["discovery"])
    restored = workload.view(discovery_at)
    assert restored["discoveryRead"] is True
    assert workload.bucket(restored)["inspections"][0]["categories"] == [
        "EMAIL_ADDRESS"
    ]


def test_shared_resource_partial_views_and_retained_ownership(
    authenticated_client, scans_fixture
):
    from unittest.mock import patch

    from api.models import Provider
    from api.v1.workloads import WorkloadViewSet
    from architecture_evidence.contract import content_digest

    web, data, _ = scans_fixture
    for scan in (web, data):
        scan.provider.connected = True
        scan.provider.save(update_fields=["connected"])
    left, right = payload_for(web), payload_for(data)
    for payload in (left, right):
        payload["source"]["services"].extend(["cloudfront", "s3"])
        payload["relationships"] = []
        payload["resources"] = payload["resources"][:1]
    left["resources"][0].update(
        service="cloudfront",
        kind="distribution",
        region="global",
        nativeId=f"arn:aws:cloudfront::{web.provider.uid}:distribution/SITE",
        workloadGroups=["application-" + "b" * 64],
        originReferences=[content_digest([web.provider.uid, "sensitive-example", ""])],
    )
    right["resources"][0].update(
        service="s3",
        kind="bucket",
        nativeId="arn:aws:s3:::sensitive-example",
        workloadGroups=["application-" + "a" * 64],
    )
    save = publish_snapshot(web.tenant_id, web.id, left)
    shared = publish_snapshot(data.tenant_id, data.id, right)
    client = authenticated_client
    rows = listing(client)
    assert len(rows) == 2
    site = next(
        item for item in rows if item["attributes"]["environments"][0]["suggested"]
    )
    path = reverse("workload-detail", kwargs={"pk": site["id"]})
    view = client.get(path).json()["data"]["attributes"]["view"]
    assert len(view["edges"]) == 1
    key = next(n["key"] for n in view["nodes"] if n["service"] == "s3")
    assert command(client, site, "confirm", selection=[key]).status_code == 200
    full = _open_history(client, site, view["key"])
    assert len(full) == 3
    assert len(full[save.inserted_at.isoformat()]["nodes"]) == 1
    assert len(full[shared.inserted_at.isoformat()]["nodes"]) == 2
    with patch.object(
        WorkloadViewSet,
        "get_provider_queryset",
        return_value=Provider.objects.filter(id=web.provider_id),
    ):
        partial = client.get(path)
        displayed = partial.json()["data"]["attributes"]["view"]
        assert displayed["partial"] and not displayed["editable"]
        assert displayed["edges"] == [] and len(displayed["nodes"]) == 1
        assert (
            b"sensitive-example" not in partial.content
            and str(data.provider.uid).encode() not in partial.content
        )
        assert command(client, site, "rename", name="test").status_code == 403
        visible = _open_history(client, site, view["key"])
        assert list(visible) == [save.inserted_at.isoformat()]
        for hidden in full.keys() - visible.keys():
            assert client.get(path, {"filter[at]": hidden}).status_code == 404
        assert (
            client.get(
                reverse("workload-list"), {"filter[resource]": str(uuid4())}
            ).json()["data"]
            == []
        )
    assert save.scan_id == web.id


def test_manual_split_merge_and_rename_survive_scan(authenticated_client, deployed):
    scan, payload = deployed
    publish_snapshot(scan.tenant_id, scan.id, payload)
    client = authenticated_client
    (item,) = listing(client)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})
    view = client.get(path).json()["data"]["attributes"]["view"]
    node = next(n for n in view["nodes"] if n["membership"] == "suggested")
    assert (
        command(
            client, item, "split", selection=[node["key"]], name="Reports"
        ).status_code
        == 200
    )
    rows = listing(client)
    assert len(rows) == 2
    new = next(row for row in rows if row["attributes"]["name"] == "Reports")
    split_key = new["attributes"]["environments"][0]["key"]
    assert len(_open_history(client, new, split_key)) == 1
    assert command(client, new, "rename", name="Data").status_code == 200
    assert len(_open_history(client, new, split_key)) == 2
    original = next(row for row in rows if row["id"] == item["id"])
    dst = original["attributes"]["environments"][0]
    new = next(row for row in listing(client) if row["id"] == new["id"])
    assert (
        command(
            client, new, "merge", target=dst["key"], target_revision=dst["revision"]
        ).status_code
        == 200
    )
    (merged,) = listing(client)
    assert merged["attributes"]["environments"][0]["confirmed"] == 2
    history = _open_history(client, merged, dst["key"])
    assert next(iter(history.values()))["confirmed"] == 2
    payload["resources"].reverse()
    publish_snapshot(scan.tenant_id, scan.id, payload)
    assert len(listing(client)) == 1


def test_retained_evidence_can_be_backfilled_and_stays_in_its_tenant(
    deployed, authenticated_client
):
    from api.db_utils import rls_transaction
    from api.models import WorkloadIndex
    from django.core.management import call_command

    scan, payload = deployed
    publish_snapshot(scan.tenant_id, scan.pk, payload)
    with rls_transaction(scan.tenant_id):
        WorkloadIndex.objects.filter(tenant_id=scan.tenant_id).delete()
    assert len(listing(authenticated_client)) == 1
    for _ in range(2):
        call_command("index_workloads", tenant=scan.tenant_id)
    with rls_transaction(scan.tenant_id):
        assert WorkloadIndex.objects.count() == 1
    # The fixture user owns the test database. Exercise actual API policies.
    from django.db import connection

    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL ROLE test")
    with rls_transaction(str(scan.tenant_id)):
        assert WorkloadIndex.objects.count() == 1
    with rls_transaction(str(uuid4())):
        assert WorkloadIndex.objects.count() == 0


@pytest.mark.parametrize("invalid", [True, False])
def test_background_generation_validates_or_falls_back(
    authenticated_client, deployed, monkeypatch, invalid
):
    from unittest.mock import patch

    from api.db_utils import rls_transaction
    from api.models import WorkloadLayout
    from architecture_evidence.workload_layout import generate_workload_layout

    scan, payload = deployed
    publish_snapshot(scan.tenant_id, scan.id, payload)
    monkeypatch.setenv(
        "OSTYA_WORKLOAD_ARCHITECT_TENANTS", json.dumps({str(scan.tenant_id): 1})
    )
    (row,) = listing(authenticated_client)
    env = row["attributes"]["environments"][0]
    path = reverse("workload-layout", kwargs={"pk": row["id"]})
    data = {
        "data": {
            "type": "workloads",
            "attributes": {"key": env["key"], "revision_id": env["revision"]},
        }
    }
    response = authenticated_client.post(
        path, json.dumps(data), content_type="application/vnd.api+json"
    )
    assert response.status_code == 200
    with rls_transaction(scan.tenant_id):
        job = WorkloadLayout.objects.get(tenant_id=scan.tenant_id)

    def present(graph, suffix):
        assert suffix == "/workload" and all(
            "nativeId" not in n for n in graph["resources"]
        )
        return {
            "plan": {
                "title": "Queues",
                "nodes": ["n1", "n3" if invalid else "n2"],
                "direction": "TB",
                "connections": [
                    {"id": e["id"], "caption": "Deliver", "journey": "Transfer"}
                    for e in graph["relationships"]
                ],
                "primary": [],
            }
        }, None

    with patch(
        "architecture_evidence.workload_layout.request_architect", side_effect=present
    ) as called:
        generate_workload_layout.run(tenant_id=str(scan.tenant_id), job_id=str(job.pk))
        assert called.call_count == 1
    with rls_transaction(scan.tenant_id):
        job.refresh_from_db()
        assert job.state == ("failed" if invalid else "ready")
        if invalid:
            assert not job.presentation
        else:
            assert len(job.presentation["order"]) == 2
    assert (
        authenticated_client.get(
            reverse("workload-detail", kwargs={"pk": row["id"]})
        ).status_code
        == 200
    )


def _open_history(client, item, environment):
    path = reverse("workload-detail", kwargs={"pk": item["id"]})
    params = {"filter[environment]": environment}
    current = client.get(path, params).json()["data"]["attributes"]["view"]
    opened = {}
    for entry in current["history"]:
        at = entry["at"]
        response = client.get(path, {**params, "filter[at]": at})
        assert response.status_code == 200, entry
        data = response.json()["data"]
        view = data["attributes"]["view"]
        assert (data["id"], view["key"], view["at"]) == (item["id"], environment, at)
        assert not view["editable"] and not view["history"]
        opened[at] = view
    assert list(opened) == sorted((h["at"] for h in current["history"]), reverse=True)
    return opened


def test_history_requires_group_membership_at_each_snapshot(
    authenticated_client, deployed
):
    scan, payload = deployed
    untagged = payload_for(scan)
    unrelated = payload_for(scan)
    unrelated["resources"][0]["nativeId"] += "-other"
    publish_snapshot(scan.tenant_id, scan.pk, unrelated)
    publish_snapshot(scan.tenant_id, scan.pk, untagged)
    first = publish_snapshot(scan.tenant_id, scan.pk, payload)
    untagged["resources"][0]["workloadGroups"] = ["application-" + "b" * 64]
    gap = publish_snapshot(scan.tenant_id, scan.pk, untagged)
    payload["relationships"][0]["qualifier"] = "queue/return"
    latest = publish_snapshot(scan.tenant_id, scan.pk, payload)

    (item,) = listing(authenticated_client)
    env = item["attributes"]["environments"][0]["key"]
    opened = _open_history(authenticated_client, item, env)
    assert list(opened) == [
        latest.inserted_at.isoformat(),
        first.inserted_at.isoformat(),
    ]
    path = reverse("workload-detail", kwargs={"pk": item["id"]})
    params = {"filter[environment]": env, "filter[at]": gap.inserted_at.isoformat()}
    assert authenticated_client.get(path, params).status_code == 404


def test_historical_link_requires_a_retained_revision(authenticated_client, deployed):
    scan, payload = deployed
    first = publish_snapshot(scan.tenant_id, scan.pk, payload)
    payload["resources"].reverse()
    second = publish_snapshot(scan.tenant_id, scan.pk, payload)
    (item,) = listing(authenticated_client)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})
    params = {"filter[at]": second.inserted_at.isoformat()}
    assert authenticated_client.get(path, params).status_code == 200
    from api.db_utils import rls_transaction

    with rls_transaction(scan.tenant_id):
        second.delete()
    assert authenticated_client.get(path, params).status_code == 404
    assert (
        authenticated_client.get(
            path, {"filter[at]": first.inserted_at.isoformat()}
        ).status_code
        == 200
    )


def test_history_uses_frozen_environment_tags(authenticated_client, deployed):
    from api.models import ResourceTag

    scan, payload = deployed
    tenant = scan.tenant_id
    main, other = payload["resources"]
    other["workloadGroups"] = main["workloadGroups"]
    prod, dev = [
        ResourceTag.objects.create(tenant_id=tenant, key="env", value=value)
        for value in ("prod", "dev")
    ]
    assets = [
        _inventory_asset(scan, node["nativeId"], "sqs", "queue", node["region"])
        for node in (main, other)
    ]
    for asset in assets:
        asset.tags.add(dev, through_defaults={"tenant_id": tenant})
    early = publish_snapshot(tenant, scan.pk, payload)
    assets[0].tags.set([prod], through_defaults={"tenant_id": tenant})
    payload["relationships"][0]["qualifier"] = "queue/production"
    both = publish_snapshot(tenant, scan.pk, payload)

    (item,) = listing(authenticated_client)
    envs = {e["title"]: e["key"] for e in item["attributes"]["environments"]}
    production = _open_history(authenticated_client, item, envs["Production"])
    development = _open_history(authenticated_client, item, envs["Development"])
    assert list(production) == [both.inserted_at.isoformat()]
    assert [v["confirmed"] for v in development.values()] == [1, 2]
    assert development[early.inserted_at.isoformat()]["title"] == "Development"


def test_late_enrichment_replaces_only_its_own_scan(authenticated_client, deployed):
    from api.models import Scan
    from django.utils import timezone

    scan, payload = deployed
    tenant = scan.tenant_id
    first = publish_snapshot(tenant, scan.pk, payload)
    later = Scan.objects.create(
        tenant_id=tenant,
        provider=scan.provider,
        trigger="manual",
        state="completed",
        completed_at=timezone.now(),
    )
    scoped = payload_for(later)
    inherited = publish_snapshot(tenant, later.pk, scoped)
    # An enrichment changes the baseline inherited by the later scoped scan.
    corrected = payload_for(scan)
    corrected["resources"][0]["workloadGroups"] = ["application-" + "b" * 64]
    publish_snapshot(tenant, scan.pk, corrected)
    scoped["resources"][0]["workloadGroups"] = payload["resources"][0]["workloadGroups"]
    latest = publish_snapshot(tenant, later.pk, scoped)
    (item,) = listing(authenticated_client)
    env = item["attributes"]["environments"][0]["key"]
    views = _open_history(authenticated_client, item, env)
    assert list(views) == [
        s.inserted_at.isoformat() for s in (latest, inherited, first)
    ]


@pytest.mark.parametrize("indexed", [True, False])
def test_history_batches_retained_versions(authenticated_client, deployed, indexed):
    from api.models import WorkloadIndex
    from django.db import connection
    from django.test.utils import CaptureQueriesContext

    scan, payload = deployed
    publish_snapshot(scan.tenant_id, scan.pk, payload)
    (item,) = listing(authenticated_client)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})

    def history_queries(size):
        if not indexed:
            WorkloadIndex.objects.filter(tenant_id=scan.tenant_id).delete()
        with CaptureQueriesContext(connection) as queries:
            response = authenticated_client.get(path)
        assert len(response.json()["data"]["attributes"]["view"]["history"]) == size
        return len(queries)

    baseline = history_queries(1)
    for i in range(96):
        payload["relationships"][0]["qualifier"] = f"queue/version-{i}"
        publish_snapshot(scan.tenant_id, scan.pk, payload)
    assert history_queries(97) <= baseline + 4


def test_many_applications_are_paginated_after_grouping(deployed, authenticated_client):
    scan, payload = deployed
    from copy import deepcopy

    for i in range(35):
        resource = deepcopy(payload["resources"][0])
        resource.update(
            id=f"queue-{i}",
            nativeId=resource["nativeId"] + str(i),
            workloadGroups=[f"application-{i:064x}"],
        )
        payload["resources"].append(resource)
    publish_snapshot(scan.tenant_id, scan.pk, payload)
    page = authenticated_client.get(
        reverse("workload-list"), {"page[number]": 2, "page[size]": 30}
    ).json()
    assert page["meta"]["pagination"]["count"] == 36
    assert len(page["data"]) == 6
    assert page["meta"]["workloads"]["unassessed"] == 37


def test_incomplete_collections_do_not_remove_an_application(
    deployed, authenticated_client
):
    from api.models import Scan
    from django.utils import timezone

    scan, payload = deployed
    payload["source"]["mode"] = "full"
    payload["source"]["checks"] = []
    publish_snapshot(scan.tenant_id, scan.pk, payload)
    (original,) = listing(authenticated_client)
    payload["resources"] = []
    payload["evidence"] = []
    payload["relationships"] = []
    payload["coverage"][0].update(status="denied")
    payload["coverage"][0].pop("count")
    for _ in range(3):
        later = Scan.objects.create(
            tenant_id=scan.tenant_id,
            provider=scan.provider,
            trigger="manual",
            state="completed",
            completed_at=timezone.now(),
        )
        payload["source"]["scanId"] = str(later.pk)
        publish_snapshot(scan.tenant_id, later.pk, payload)
    (item,) = listing(authenticated_client)
    assert item["id"] == original["id"]
    assert item["attributes"]["environments"][0]["uncertain"] == 2
    key = item["attributes"]["environments"][0]["key"]
    views = _open_history(authenticated_client, item, key)
    assert [v["uncertain"] for v in views.values()] == [2, 2, 2, 0]
    # A complete listing in the relevant scope can establish absence.
    payload["coverage"][0].update(status="empty", count=0)
    publish_snapshot(scan.tenant_id, later.pk, payload)
    assert listing(authenticated_client) == []


def test_large_check_set_and_shared_finding_count_once(authenticated_client, deployed):
    from api.models import Finding, Resource, ResourceFindingMapping

    scan, payload = deployed
    tenant = scan.tenant_id
    payload["source"]["services"].append("s3")
    bucket = payload["resources"][1]
    bucket.update(
        nativeId="arn:aws:s3:::shared",
        service="s3",
        kind="bucket",
        workloadGroups=["application-" + "b" * 64],
    )
    asset = Resource.objects.create(
        provider=scan.provider,
        tenant_id=tenant,
        name="Reports",
        region=bucket["region"],
        service="s3",
        type="bucket",
        uid=bucket["nativeId"],
    )
    checks = Finding.objects.bulk_create(
        [
            Finding(
                tenant_id=tenant,
                scan=scan,
                uid=f"reports-{i:05}",
                check_id="reports",
                severity="high",
                impact="high",
                status="FAIL" if i == 4000 else "PASS",
            )
            for i in range(4001)
        ],
        batch_size=400,
    )
    ResourceFindingMapping.objects.bulk_create(
        [
            ResourceFindingMapping(
                tenant_id=tenant, finding_id=check.pk, resource_id=asset.pk
            )
            for check in checks
        ],
        batch_size=400,
    )
    publish_snapshot(tenant, scan.id, payload, include_assessments=True)
    response = authenticated_client.get(
        reverse("workload-list"), {"filter[resource]": str(asset.pk)}
    )
    assert response.status_code == 200
    rows = response.json()["data"]
    assert len(rows) == 2
    memberships = {
        env["match"]: (env["issues"], env["possible"])
        for item in rows
        for env in item["attributes"]["environments"]
    }
    assert memberships == {"suggested": (0, 1), "confirmed": (1, 0)}
    totals = response.json()["meta"]["workloads"]
    assert totals["issues"] == 1 and totals["possible"] == 0


def test_network_projection_uses_only_placement_in_the_same_scope():
    from architecture_evidence.workload_index import _network

    scope = {"accountId": "account-a", "region": "eu-west-2"}
    inventory = {
        "v": {**scope, "id": "v", "kind": "vpc", "nativeId": "vpc-123"},
        "s": {
            **scope,
            "id": "s",
            "kind": "subnet",
            "nativeId": "subnet-456",
            "placement": {"vpc": "v", "zone": "eu-west-2a"},
        },
        "other": {
            **scope,
            "id": "other",
            "kind": "subnet",
            "nativeId": "hidden",
            "accountId": "account-b",
        },
    }
    node = {
        **scope,
        "kind": "instance",
        "placement": {"vpc": "v", "subnets": ["s", "s", "other", "unknown"]},
    }
    assert _network(node, inventory) == {
        "vpc": "vpc-123",
        "subnets": [{"name": "subnet-456", "zone": "eu-west-2a"}],
    }
    assert _network({**node, "region": "us-east-1"}, inventory) == {}
    inventory["s"]["placement"]["vpc"] = "another"
    assert _network(node, inventory) == {"vpc": "vpc-123"}
    assert _network({}, inventory) == {}
