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


def test_forbidden_or_unknown_workload_is_absent(authenticated_client, deployed):
    scan, payload = deployed
    publish_snapshot(scan.tenant_id, scan.id, payload)
    (item,) = listing(authenticated_client)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})
    assert authenticated_client.get(path).status_code == 200
    scan.provider.connected = False
    scan.provider.save(update_fields=["connected"])
    assert listing(authenticated_client) == []
    assert authenticated_client.get(path).status_code == 404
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


def test_bucket_combines_security_and_discovery_and_recheck_preserves_history(
    authenticated_client, deployed
):
    from api.models import DiscoveryRun, DiscoverySource, Finding, Resource, Scan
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
    DiscoveryRun.objects.create(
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
    saved = publish_snapshot(tenant, scan.id, payload)
    (item,) = listing(authenticated_client)
    path = reverse("workload-detail", kwargs={"pk": item["id"]})

    def view(params=None):
        response = authenticated_client.get(path, params or {})
        assert b"hidden" not in response.content
        return response.json()["data"]["attributes"]["view"]

    assert view()["possible"] == 1
    check = Scan.objects.create(
        tenant_id=tenant,
        provider=scan.provider,
        trigger="manual",
        state="completed",
        completed_at=timezone.now(),
    )
    assessment(check, "PASS")
    assert view()["possible"] == 0
    node = next(n for n in view()["nodes"] if n["resource"] == str(asset.pk))
    assert node["inspections"][0]["categories"] == ["EMAIL_ADDRESS"]
    assert view({"filter[at]": saved.inserted_at.isoformat()})["possible"] == 1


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
    publish_snapshot(data.tenant_id, data.id, right)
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
        assert (
            b"sensitive-example"
            not in client.get(path, {"filter[at]": view["history"][0]["at"]}).content
        )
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
    assert command(client, new, "rename", name="Data").status_code == 200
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
