"""Run scan persistence in the worker image with synthetic collector output."""

import json
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from architecture_evidence.storage import publish_snapshot
from django.contrib.auth import get_user_model
from tasks.jobs.connection import check_provider_connection
from tasks.jobs.scan import perform_prowler_scan

from api.db_utils import rls_transaction
from api.models import AgentPolicy, Finding, Provider, Scan, StateChoices
from api.rbac.permissions import get_role
from prowler.lib.check.models import Severity

# Sign-in selects the bundled end-to-end user's tenant. Place the scan there
# so the API and browser see the finding under the user's actual permissions.
user = get_user_model().objects.using("admin").get(email="e2e@prowler.com")
tenant_id = str(user.memberships.using("admin").get().tenant_id)
check_id = "s3_bucket_public_access"
title = "Ostya fixture checks the example bucket"
with rls_transaction(tenant_id):
    # The isolated workload browser test exercises the Discovery tab. Give
    # its fixture role metadata read access only, with no scan or export grant.
    role = get_role(user, tenant_id)
    AgentPolicy.objects.create(
        tenant_id=tenant_id,
        discovery={"enabled": True, "read": [str(role.pk)]},
    )
    provider = Provider.objects.get(
        pk=os.environ["OSTYA_SMOKE_PROVIDER_ID"],
        tenant_id=tenant_id,
        provider=Provider.ProviderChoices.AWS,
    )
    with patch(
        "tasks.jobs.connection.prowler_provider_connection_test",
        return_value=SimpleNamespace(is_connected=True, error=None),
    ):
        connection = check_provider_connection(str(provider.id))
    assert connection["connected"]
    scan = Scan.objects.create(
        tenant_id=tenant_id,
        provider=provider,
        name="Ostya milestone 0 fixture scan",
        trigger=Scan.TriggerChoices.MANUAL,
    )

finding = SimpleNamespace(
    uid=f"ostya-foundation-{scan.id}",
    status="FAIL",
    status_extended=title,
    severity=Severity.medium,
    check_id=check_id,
    get_metadata=lambda: {"checkid": check_id, "checktitle": title},
    resource_uid="arn:aws:s3:::ostya-foundation-fixture",
    resource_name="ostya-foundation-fixture",
    region="us-east-1",
    service_name="s3",
    resource_type="AwsS3Bucket",
    resource_tags={"workload": "ostya-foundation-smoke"},
    muted=False,
    raw={},
    resource_metadata={},
    resource_details="Synthetic finding from the foundation smoke",
    partition="aws",
    compliance={},
)

# Substitute cloud access and collector output at the scan job boundary.
with (
    patch(
        "tasks.jobs.scan.initialize_prowler_provider",
        return_value=SimpleNamespace(get_regions=lambda: ["us-east-1"]),
    ),
    patch(
        "tasks.jobs.scan.ProwlerScan",
        return_value=SimpleNamespace(scan=lambda: iter([(100.0, [finding])])),
    ),
):
    perform_prowler_scan(tenant_id, str(scan.id), str(provider.id), [check_id])

with rls_transaction(tenant_id):
    scan.refresh_from_db()
    assert scan.state == StateChoices.COMPLETED and scan.progress == 100
    assert Finding.objects.filter(scan=scan, uid=finding.uid).exists()

sample = Path("architecture_evidence/sample-v1.json")
payload = json.loads(sample.read_text())
payload["source"].update(scanId=str(scan.id), connectionId=str(provider.id))
publish_snapshot(tenant_id, str(scan.id), payload)

print(f"OSTYA_SMOKE_SCAN_ID={scan.id}")
