"""Fixtures shared by the Alerts API suites."""

import pytest
from api.db_utils import rls_transaction
from django.utils import timezone


@pytest.fixture
def pending(authenticated_client, findings_fixture, create_test_user):
    from api.alerting import on_scan
    from api.models import AlertNotice, AlertRule, Scan
    from api.tests.test_alerts import create

    row = findings_fixture[0]
    tenant = row.tenant_id
    c = authenticated_client
    key = create(c, recipient_emails=[create_test_user.email], trigger="after_scan")
    with rls_transaction(str(tenant)):
        Scan.objects.filter(tenant_id=tenant).exclude(pk=row.scan_id).update(
            completed_at=None
        )
        Scan.objects.filter(pk=row.scan_id).update(completed_at=timezone.now())
    processed = on_scan(tenant, row.scan_id)
    assert processed == 1
    with rls_transaction(str(tenant)):
        return (
            tenant,
            AlertRule.objects.get(pk=key),
            AlertNotice.objects.get(tenant_id=tenant),
        )
