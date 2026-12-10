import json
from pathlib import Path

import pytest
from api.db_utils import rls_transaction
from api.models import ProviderGroupMembership, RoleProviderGroupRelationship
from architecture_evidence.contract import EvidenceContractError
from architecture_evidence.storage import publish_snapshot
from django.urls import reverse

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
