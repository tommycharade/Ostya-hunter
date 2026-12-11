import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
from api.db_utils import rls_transaction
from api.models import (
    ArchitectureViewJob,
    ProviderGroupMembership,
    RoleProviderGroupRelationship,
)
from architecture_evidence.contract import EvidenceContractError
from architecture_evidence.generation import (
    cancel_architecture_view,
    generate_architecture_view,
    start_architecture_view,
)
from architecture_evidence.storage import publish_cartography_network, publish_snapshot
from django.urls import reverse
from tasks.jobs.scan import perform_prowler_scan

pytestmark = pytest.mark.django_db


def payload_for(scan):
    sample_file = Path(__file__).parents[2] / "architecture_evidence" / "sample-v1.json"
    payload = json.loads(sample_file.read_text())
    payload["source"].update(
        scanId=str(scan.pk),
        connectionId=str(scan.provider_id),
        accountId=scan.provider.uid,
    )
    for resource in payload["resources"]:
        resource["accountId"] = scan.provider.uid
        resource["nativeId"] = resource["nativeId"].replace(
            ":000000000000:", f":{scan.provider.uid}:"
        )
    return payload


def test_publish_retains_versions_and_checks_scope(scans_fixture):
    scan, other, _ = scans_fixture
    payload = payload_for(scan)
    initial = publish_snapshot(str(scan.tenant_id), str(scan.pk), payload)
    assert publish_snapshot(str(scan.tenant_id), str(scan.pk), payload).pk == initial.pk

    with pytest.raises(EvidenceContractError):
        publish_snapshot(str(scan.tenant_id), str(other.pk), payload)

    payload["relationships"][0]["qualifier"] = "queue/updated"
    revised = publish_snapshot(str(scan.tenant_id), str(scan.pk), payload)
    assert revised.pk != initial.pk
    with rls_transaction(str(scan.tenant_id)):
        initial.refresh_from_db()
    assert initial.payload["relationships"][0]["qualifier"] == "queue/dead-letter"


def test_completed_scan_retains_the_original_aws_service_scope(scans_fixture):
    scan, _, _ = scans_fixture
    check = "ec2_ebs_default_encryption"
    services = {"ec2": {check}}

    class ActiveProvider:
        audit_resources = []
        session = SimpleNamespace(current_session=object())
        identity = SimpleNamespace(account=scan.provider.uid)

        def generate_regional_clients(self, service):
            return {"eu-west-2": object()}

    def consume_scan():
        services.clear()
        return iter([])

    with (
        patch("tasks.jobs.scan.AwsProvider", ActiveProvider),
        patch(
            "tasks.jobs.scan.initialize_prowler_provider", return_value=ActiveProvider()
        ),
        patch(
            "tasks.jobs.scan.ProwlerScan",
            return_value=SimpleNamespace(
                service_checks_to_execute=services,
                scan=consume_scan,
            ),
        ),
        patch(
            "tasks.jobs.scan.capture_aws_network", return_value=payload_for(scan)
        ) as capture,
    ):
        perform_prowler_scan(
            str(scan.tenant_id), str(scan.id), str(scan.provider_id), [check]
        )

    assert capture.call_args.kwargs["resource_scoped"] is False
    assert capture.call_args.kwargs["checks"] == [check]


def test_cartography_publishes_new_version_for_exact_scan(scans_fixture):
    scan, other, _ = scans_fixture
    payload = payload_for(scan)
    region = payload["source"]["regions"][0]
    payload["source"]["mode"] = "full"
    payload["source"]["services"].append("ec2")
    initial = publish_snapshot(scan.tenant_id, scan.pk, payload)
    graph_id = uuid4()
    staged = Mock()
    staged.run.return_value = [
        Mock(
            data=lambda: {
                "kind": "vpc",
                "native_id": "vpc-staged",
                "region": region,
                "parent": None,
                "zone": None,
            }
        )
    ]

    assert (
        publish_cartography_network(
            scan.tenant_id,
            scan.pk,
            other.provider_id,
            graph_id,
            staged,
            failed=False,
        )
        is None
    )
    staged.run.assert_not_called()

    revised = publish_cartography_network(
        scan.tenant_id,
        scan.pk,
        scan.provider_id,
        graph_id,
        staged,
        failed=False,
    )
    assert revised.pk != initial.pk
    assert any(
        resource["nativeId"] == "vpc-staged"
        for resource in revised.payload["resources"]
    )
    with rls_transaction(scan.tenant_id):
        initial.refresh_from_db()
    assert initial.payload == payload
    assert (
        publish_cartography_network(
            scan.tenant_id,
            scan.pk,
            scan.provider_id,
            graph_id,
            staged,
            failed=False,
        ).pk
        == revised.pk
    )


def test_read_is_bound_to_the_current_provider_access(
    authenticated_client, scans_fixture
):
    scan, other, _ = scans_fixture
    scan.provider.connected = True
    scan.provider.save(update_fields=["connected"])
    revision = publish_snapshot(str(scan.tenant_id), str(scan.pk), payload_for(scan))
    url = reverse("scan-architecture-evidence", kwargs={"pk": scan.pk})
    authorized = authenticated_client.get(url)
    assert authorized.status_code == 200
    data = authorized.json()["data"]
    assert data["id"] == str(revision.pk)
    assert data["type"] == "architecture-snapshots"
    assert data["attributes"]["payload"] == revision.payload

    historical_url = reverse(
        "scan-architecture-evidence-version",
        kwargs={"pk": scan.pk, "version": revision.pk},
    )
    assert authenticated_client.get(historical_url).status_code == 200
    other_url = reverse(
        "scan-architecture-evidence-version",
        kwargs={"pk": other.pk, "version": revision.pk},
    )
    assert authenticated_client.get(other_url).status_code == 404

    scan.provider.connected = False
    scan.provider.save(update_fields=["connected"])
    assert authenticated_client.get(url).status_code == 404


def test_list_architecture_scans_filters_before_pagination(
    authenticated_client, scans_fixture
):
    scan, other, _ = scans_fixture
    scan.provider.connected = True
    scan.provider.save(update_fields=["connected"])
    publish_snapshot(scan.tenant_id, scan.pk, payload_for(scan))
    path = reverse("scan-list")
    queries = {
        "filter[architecture_available]": "true",
        "filter[provider]": str(scan.provider_id),
    }
    response = authenticated_client.get(path, queries)
    assert response.status_code == 200
    assert [row["id"] for row in response.json()["data"]] == [str(scan.pk)]
    queries["filter[provider]"] = str(other.provider_id)
    assert authenticated_client.get(path, queries).json()["data"] == []


def test_generation_deduplicates_and_cancelled_work_cannot_publish(scans_fixture):
    scan, _, _ = scans_fixture
    scan.provider.connected = True
    scan.provider.save(update_fields=["connected"])
    package = payload_for(scan)
    snapshot = publish_snapshot(scan.tenant_id, scan.pk, package)
    resources = [row["id"] for row in package["resources"]]
    routes = [row["id"] for row in package["relationships"]]
    args = (scan.tenant_id, scan.pk, snapshot.pk, resources, routes)
    first = start_architecture_view(*args)
    assert start_architecture_view(*args).pk == first.pk

    def cancel_before_return(*_):
        cancel_architecture_view(scan.tenant_id, first.pk)
        return {"plan": {"title": "Late"}}, ""

    with patch(
        "architecture_evidence.generation._request_presentation",
        side_effect=cancel_before_return,
    ):
        generate_architecture_view.run(str(scan.tenant_id), str(first.pk))
    with rls_transaction(scan.tenant_id):
        first.refresh_from_db()
    assert first.state == ArchitectureViewJob.State.CANCELLED
    assert first.result is None

    retried = start_architecture_view(*args, regenerate=True)
    assert retried.pk != first.pk
    assert retried.snapshot_id == first.snapshot_id
    assert retried.selection_digest == first.selection_digest
    with patch(
        "architecture_evidence.generation._request_presentation",
        return_value=({"plan": {"title": "Ready"}}, ""),
    ):
        generate_architecture_view.run(str(scan.tenant_id), str(retried.pk))
    with rls_transaction(scan.tenant_id):
        retried.refresh_from_db()
    assert retried.state == ArchitectureViewJob.State.READY


def test_generate_view_api_binds_selection_to_scan_and_snapshot(
    authenticated_client, scans_fixture
):
    scan, other, _ = scans_fixture
    scan.provider.connected = True
    scan.provider.save(update_fields=["connected"])
    evidence = payload_for(scan)
    snapshot = publish_snapshot(scan.tenant_id, scan.pk, evidence)
    path = reverse("scan-architecture-view-create", kwargs={"pk": scan.pk})
    data = {
        "data": {
            "type": "architecture-view-jobs",
            "attributes": {
                "snapshot_id": str(snapshot.pk),
                "resource_ids": [node["id"] for node in evidence["resources"]],
                "relationship_ids": [edge["id"] for edge in evidence["relationships"]],
            },
        }
    }
    response = authenticated_client.post(
        path, json.dumps(data), content_type="application/vnd.api+json"
    )
    assert response.status_code == 202, response.json()
    job = response.json()["data"]["id"]
    illegal = reverse(
        "scan-architecture-view-job", kwargs={"pk": other.pk, "job_id": job}
    )
    assert authenticated_client.get(illegal).status_code == 404
    scoped = reverse(
        "scan-architecture-view-job", kwargs={"pk": scan.pk, "job_id": job}
    )
    assert (
        authenticated_client.get(scoped).json()["data"]["attributes"]["state"]
        == "queued"
    )
    cancelled = authenticated_client.post(scoped)
    assert cancelled.status_code == 200, cancelled.json()
    assert cancelled.json()["data"]["attributes"]["state"] == "cancelled"


def test_architecture_respects_provider_groups_and_tenant_boundaries(
    authenticated_client,
    authenticated_client_for_tenant_factory,
    create_test_user_rbac_limited,
    provider_groups_fixture,
    scans_fixture,
    tenants_fixture,
):
    first, second, _ = scans_fixture
    tenant, other_tenant, _ = tenants_fixture
    allowed, hidden, _ = provider_groups_fixture
    role = create_test_user_rbac_limited.roles.get(tenant=tenant)
    RoleProviderGroupRelationship.objects.create(
        tenant=tenant, role=role, provider_group=allowed
    )
    for scan, group in ((first, allowed), (second, hidden)):
        ProviderGroupMembership.objects.create(
            tenant=tenant, provider=scan.provider, provider_group=group
        )
        scan.provider.connected = True
        scan.provider.save(update_fields=["connected"])
        publish_snapshot(str(tenant.pk), str(scan.pk), payload_for(scan))

    scoped_client = authenticated_client_for_tenant_factory(
        create_test_user_rbac_limited, tenant
    )
    different_tenant_client = authenticated_client_for_tenant_factory(
        authenticated_client.user, other_tenant
    )
    allowed_path = reverse("scan-architecture-evidence", kwargs={"pk": first.pk})
    hidden_path = reverse("scan-architecture-evidence", kwargs={"pk": second.pk})
    assert scoped_client.get(allowed_path).status_code == 200
    assert scoped_client.get(hidden_path).status_code == 404
    assert different_tenant_client.get(allowed_path).status_code == 404
