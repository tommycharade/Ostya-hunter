import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
from api.db_utils import rls_transaction
from api.models import (
    ArchitectureObservation,
    ArchitectureProfile,
    ArchitectureViewJob,
    Finding,
    Provider,
    ProviderGroupMembership,
    Resource,
    RoleProviderGroupRelationship,
    Scan,
)
from architecture_evidence.assessments import attach_assessments
from architecture_evidence.contract import EvidenceContractError
from architecture_evidence.design_runs import (
    cancel_design_run,
    generate_design_revision,
    start_design_run,
)
from architecture_evidence.designs import create_design
from architecture_evidence.generation import (
    cancel_architecture_view,
    generate_architecture_view,
    start_architecture_view,
)
from architecture_evidence.observations import collect_architecture_observation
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


def test_findings_bind_by_exact_region_and_resource_uid(
    scans_fixture, findings_fixture, resources_fixture
):
    scan, _, _ = scans_fixture
    resource = resources_fixture[0]
    finding = findings_fixture[0]
    payload = payload_for(scan)
    payload["source"]["regions"].append(resource.region)
    payload["resources"][0].update(region=resource.region, nativeId=resource.uid)
    payload["resources"][1]["nativeId"] = payload["resources"][0]["nativeId"].replace(
        f":{resource.region}:", ":eu-west-2:"
    )

    saved = publish_snapshot(scan.tenant_id, scan.pk, payload, include_assessments=True)
    assert saved.payload["assessments"] == [
        {
            "resourceId": payload["resources"][0]["id"],
            "findingId": str(finding.pk),
            "title": finding.check_id,
            "status": "FAIL",
            "severity": "critical",
        }
    ]


def test_azure_findings_bind_arm_ids_and_region_display_names(tenants_fixture):
    tenant = tenants_fixture[0]
    subscription = str(uuid4())
    provider = Provider.objects.create(
        tenant=tenant, provider="azure", uid=subscription
    )
    scan = Scan.objects.create(
        tenant=tenant, provider=provider, trigger=Scan.TriggerChoices.MANUAL
    )
    group = f"/subscriptions/{subscription}/resourceGroups/Apps/providers/Microsoft.Web"
    candidates = [
        ("primary", "UK South", "uksouth"),
        ("secondary", "UK West", "uksouth"),
    ]
    snapshot = {"source": {"cloud": "azure"}, "resources": []}
    matches = []
    for name, stored_region, graph_region in candidates:
        native_id = f"{group}/sites/{name}"
        resource = Resource.objects.create(
            tenant=tenant,
            provider=provider,
            uid=native_id,
            name=name,
            region=stored_region,
            service="app",
            type="Microsoft.Web/sites",
        )
        finding = Finding.objects.create(
            tenant=tenant,
            scan=scan,
            uid=name,
            check_id="app_function_access_keys_configured",
            check_metadata={"checktitle": "Function keys are configured"},
            status="FAIL",
            severity="medium",
            impact="medium",
        )
        finding.add_resources([resource])
        snapshot["resources"].append(
            {"nativeId": native_id.lower(), "region": graph_region, "id": name}
        )
        matches.append(str(finding.pk))

    assessments = attach_assessments(snapshot, scan)["assessments"]
    assert [(row["resourceId"], row["findingId"]) for row in assessments] == [
        ("primary", matches[0])
    ]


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


def test_two_scans_in_one_worker_use_only_their_provider_session(scans_fixture):
    manual, scheduled, _ = scans_fixture
    check = "ec2_ebs_default_encryption"

    class ActiveProvider:
        audit_resources = []

        def __init__(self, scan, region):
            account = scan.provider.uid
            client = Mock()
            vpc = "vpc-00000000000000001"
            records = {
                "describe_vpcs": {
                    "Vpcs": [
                        {
                            "VpcId": vpc,
                            "OwnerId": account,
                            "Tags": [
                                {"Key": "owner", "Value": "synthetic-unexported-tag"}
                            ],
                        }
                    ]
                },
                "describe_subnets": {
                    "Subnets": [
                        {
                            "SubnetId": "subnet-00000000000000001",
                            "VpcId": vpc,
                            "OwnerId": account,
                            "AvailabilityZone": f"{region}a",
                        }
                    ]
                },
            }
            client.get_paginator.side_effect = lambda operation: Mock(
                paginate=Mock(return_value=iter([records[operation]]))
            )
            self.session = SimpleNamespace(
                current_session=Mock(client=Mock(return_value=client))
            )
            self.identity = SimpleNamespace(account=account)
            self.region = region

        def generate_regional_clients(self, service):
            assert service == "ec2"
            return {self.region: object()}

    providers = {
        scan.provider_id: ActiveProvider(scan, region)
        for scan, region in ((manual, "eu-west-2"), (scheduled, "us-east-1"))
    }

    def scanner(**_):
        plan = {"ec2": {check}}

        def consume():
            plan.clear()
            return iter([])

        return SimpleNamespace(service_checks_to_execute=plan, scan=consume)

    with (
        patch("tasks.jobs.scan.AwsProvider", ActiveProvider),
        patch(
            "tasks.jobs.scan.initialize_prowler_provider",
            side_effect=lambda provider, _: providers[provider.pk],
        ),
        patch("tasks.jobs.scan.ProwlerScan", side_effect=scanner),
    ):
        for scan in (manual, scheduled):
            perform_prowler_scan(
                str(scan.tenant_id), str(scan.pk), str(scan.provider_id), [check]
            )

    snapshots = []
    for scan in (manual, scheduled):
        provider = providers[scan.provider_id]
        with rls_transaction(scan.tenant_id):
            payload = scan.architecture_snapshots.get().payload
        snapshots.append(payload)
        assert payload["source"]["accountId"] == provider.identity.account
        assert payload["source"]["connectionId"] == str(scan.provider_id)
        assert payload["source"]["regions"] == [provider.region]
        assert payload["source"]["checks"] == [check]
        assert len(payload["resources"]) == 2 and len(payload["relationships"]) == 1
        assert "synthetic-unexported-tag" not in str(payload)
        assert (
            provider.session.current_session.client.call_args.kwargs["region_name"]
            == provider.region
        )
    assert {node["id"] for node in snapshots[0]["resources"]}.isdisjoint(
        node["id"] for node in snapshots[1]["resources"]
    )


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


def test_generation_deduplicates_and_cancelled_work_cannot_publish(
    authenticated_client, scans_fixture
):
    scan, _, _ = scans_fixture
    scan.provider.connected = True
    scan.provider.save(update_fields=["connected"])
    package = payload_for(scan)
    snapshot = publish_snapshot(scan.tenant_id, scan.pk, package)
    resources = [row["id"] for row in package["resources"]]
    routes = [row["id"] for row in package["relationships"]]
    args = (scan.tenant_id, scan.pk, snapshot.pk, resources, routes)
    actor = authenticated_client.user.pk
    sorted_edges = {edge["id"]: edge for edge in package["relationships"]}
    plan = {
        "title": "Order queues",
        "direction": "LR",
        "nodes": ["n1", "n2"],
        "connections": [
            {"id": f"e{index + 1}", "caption": "Queue route", "journey": "Delivery"}
            for index in range(len(routes))
        ],
        "primary": [
            f"e{index + 1}"
            for index, identity in enumerate(sorted(routes))
            if sorted_edges[identity]["kind"] in ("request", "event")
        ],
    }
    first = start_architecture_view(*args, author_id=actor)
    assert start_architecture_view(*args, author_id=actor).pk == first.pk

    def cancel_before_return(*_):
        cancel_architecture_view(scan.tenant_id, first.pk)
        return {"plan": plan}, ""

    with patch(
        "architecture_evidence.generation._request_presentation",
        side_effect=cancel_before_return,
    ):
        generate_architecture_view.run(str(scan.tenant_id), str(first.pk))
    with rls_transaction(scan.tenant_id):
        first.refresh_from_db()
    assert first.state == ArchitectureViewJob.State.CANCELLED
    assert first.result is None

    retried = start_architecture_view(*args, author_id=actor, regenerate=True)
    assert retried.pk != first.pk
    assert retried.snapshot_id == first.snapshot_id
    assert retried.selection_digest == first.selection_digest
    with patch(
        "architecture_evidence.generation._request_presentation",
        return_value=({"plan": plan}, ""),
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


def test_editable_design_preserves_source_and_rejects_stale_edits(
    authenticated_client, scans_fixture
):
    original, _, _ = scans_fixture
    original.provider.connected = True
    original.provider.save(update_fields=["connected"])
    payload = payload_for(original)
    snapshot = publish_snapshot(original.tenant_id, original.pk, payload)
    resources = [node["id"] for node in payload["resources"]]
    relationships = [edge["id"] for edge in payload["relationships"]]
    create_url = reverse("scan-architecture-design-create", kwargs={"pk": original.pk})
    media = "application/vnd.api+json"
    fields = {
        "snapshot_id": str(snapshot.pk),
        "resource_ids": resources,
        "relationship_ids": relationships,
        "name": "Orders design",
        "goal": "Review the queue path",
    }
    request = json.dumps(
        {"data": {"type": "architecture-designs", "attributes": fields}}
    )
    created = authenticated_client.post(create_url, request, content_type=media)
    assert created.status_code == 201, created.json()
    design = created.json()["data"]
    assert (
        authenticated_client.post(create_url, request, content_type=media).json()[
            "data"
        ]["id"]
        == design["id"]
    )
    initial = design["attributes"]["current_revision"]
    changes = {
        "base_revision": initial["id"],
        "request": "Review queue responsibility",
        "changes": [
            {
                "operation": "detail",
                "resourceId": resources[0],
                "field": "purpose",
                "value": "Buffer customer orders",
            },
            {
                "operation": "confirm",
                "resourceId": resources[0],
                "value": "Orders are sent after acknowledgement.",
            },
        ],
    }
    revise_url = reverse("architecture-design-revisions", kwargs={"pk": design["id"]})
    revision_request = json.dumps(
        {"data": {"type": "architecture-design-revisions", "attributes": changes}}
    )
    revised = authenticated_client.post(
        revise_url, revision_request, content_type=media
    )
    assert revised.status_code == 201, revised.json()
    updated = revised.json()["data"]["attributes"]["payload"]
    assert updated["graph"]["baseline"]["snapshotDigest"] == snapshot.digest
    assert updated["graph"]["confirmations"][0]["resourceId"] == resources[0]
    assert (
        updated["graph"]["resources"][0]["source"]
        == initial["payload"]["graph"]["resources"][0]["source"]
    )
    assert (
        authenticated_client.post(
            revise_url, revision_request, content_type=media
        ).status_code
        == 409
    )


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


def test_design_chat_pins_profile_and_publishes_only_a_current_authorised_run(
    authenticated_client, scans_fixture
):
    scan, _, _ = scans_fixture
    scan.provider.connected = True
    scan.provider.save(update_fields=["connected"])
    tenant, author = scan.tenant_id, authenticated_client.user.pk
    evidence = payload_for(scan)
    snapshot = publish_snapshot(tenant, scan.pk, evidence)
    with rls_transaction(tenant):
        profile = ArchitectureProfile.objects.create(
            tenant_id=tenant,
            cloud="aws",
            name="UK production",
            region="eu-west-2",
            compute="serverless",
            principles=["Record workload ownership"],
            is_default=True,
        )
        design = create_design(
            tenant,
            scan.pk,
            author,
            snapshot_id=snapshot.pk,
            resource_ids=[node["id"] for node in evidence["resources"]],
            relationship_ids=[edge["id"] for edge in evidence["relationships"]],
            name="Orders design",
            goal="Review processing",
        )
        base = design.revisions.get(number=1)
    finished = {
        "model": "fixture",
        "provider": "fixture",
        "route": "fixture",
        "contractHash": "fixture",
        "plannerVersion": "fixture",
        "plan": {
            "message": "Added an options note.",
            "clarification": False,
            "edits": [
                {
                    "operation": "detail",
                    "resourceId": "n1",
                    "field": "purpose",
                    "value": "Buffer orders",
                },
            ],
        },
    }
    cancelled = start_design_run(
        tenant, design.pk, author, base.pk, "Mark the queue purpose", "default"
    )
    cancel_design_run(tenant, cancelled.pk)
    run = start_design_run(
        tenant, design.pk, author, base.pk, "Mark the queue purpose", "default"
    )
    with rls_transaction(tenant):
        ArchitectureProfile.objects.filter(pk=profile.pk).update(
            region="eu-west-1", version=2
        )
    with patch(
        "architecture_evidence.design_runs.request_architect",
        return_value=(finished, ""),
    ) as request:
        generate_design_revision.run(str(tenant), str(cancelled.pk))
        request.assert_not_called()
        generate_design_revision.run(str(tenant), str(run.pk))
        assert request.call_args.args[0]["profile"]["region"] == "eu-west-2"
    with rls_transaction(tenant):
        run.refresh_from_db()
        assert run.state == "ready"
        assert (
            run.result_revision.payload["graph"]["baseline"]["snapshotDigest"]
            == snapshot.digest
        )
        assert run.result_revision.payload["profile"]["settings"]["version"] == 1
        assert (
            run.result_revision.payload["profileReview"]["findings"][0]["status"]
            == "review-required"
        )
        assert design.revisions.count() == 2
        assert (
            design.revisions.get(number=1).payload["graph"]["resources"][0]["details"]
            == {}
        )


def test_architecture_profile_api_limits_reads_and_edits_to_the_active_tenant(
    authenticated_client, authenticated_client_for_tenant_factory, tenants_fixture
):
    path = reverse("architecture-profile-list")
    media = "application/vnd.api+json"
    first = {
        "cloud": "azure",
        "name": "London profile",
        "region": "uksouth",
        "is_default": True,
    }
    data = {"type": "architecture-profiles", "attributes": first}
    created = authenticated_client.post(
        path, json.dumps({"data": data}), content_type=media
    )
    assert created.status_code == 201, created.json()
    row = created.json()["data"]
    identity = row["id"]
    assert row["attributes"]["version"] == 1
    assert [
        item["id"]
        for item in authenticated_client.get(path, {"filter[cloud]": "azure"}).json()[
            "data"
        ]
    ] == [identity]
    assert authenticated_client.get(path, {"filter[cloud]": "aws"}).json()["data"] == []
    url = reverse("architecture-profile-detail", kwargs={"pk": identity})
    changed = {
        "type": "architecture-profiles",
        "id": identity,
        "attributes": {"region": "ukwest"},
    }
    response = authenticated_client.patch(
        url, json.dumps({"data": changed}), content_type=media
    )
    assert response.status_code == 200, response.json()
    assert response.json()["data"]["attributes"]["version"] == 2
    assert response.json()["data"]["attributes"]["region"] == "ukwest"
    _, other_tenant, _ = tenants_fixture
    other = authenticated_client_for_tenant_factory(
        authenticated_client.user, other_tenant
    )
    assert other.get(path).json()["data"] == []
    assert other.get(url).status_code == 404


def test_observation_api_preserves_snapshot_scope_and_reports_worker_denial(
    authenticated_client, scans_fixture
):
    scan, other, _ = scans_fixture
    scan.provider.connected = True
    scan.provider.save(update_fields=["connected"])
    evidence = payload_for(scan)
    snapshot = publish_snapshot(scan.tenant_id, scan.pk, evidence)
    fields = {
        "snapshot_id": str(snapshot.pk),
        "resource_ids": [evidence["resources"][0]["id"]],
        "region": "eu-west-2",
        "minutes": 15,
    }
    response = authenticated_client.post(
        reverse("scan-architecture-observation-create", kwargs={"pk": scan.pk}),
        json.dumps(
            {"data": {"type": "architecture-observations", "attributes": fields}}
        ),
        content_type="application/vnd.api+json",
    )
    assert response.status_code == 202, response.json()
    row = response.json()["data"]
    assert row["attributes"]["snapshot_id"] == str(snapshot.pk)
    hidden = reverse(
        "scan-architecture-observation",
        kwargs={"pk": other.pk, "observation_id": row["id"]},
    )
    assert authenticated_client.get(hidden).status_code == 404
    with (
        patch("architecture_evidence.observations.may_manage_scan", return_value=False),
        patch(
            "architecture_evidence.observations.initialize_prowler_provider"
        ) as initialize,
    ):
        collect_architecture_observation.run(str(scan.tenant_id), row["id"])
        initialize.assert_not_called()
    with rls_transaction(scan.tenant_id):
        saved = ArchitectureObservation.objects.get(pk=row["id"])
        assert saved.state == "failed" and saved.result == {"status": "unavailable"}
