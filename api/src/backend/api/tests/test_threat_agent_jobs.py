import json
from datetime import timedelta
from uuid import uuid4

import pytest
from api.db_utils import rls_transaction
from api.models import AgentJob
from api.tests.test_architecture_snapshots import payload_for
from architecture_evidence.designs import create_design
from architecture_evidence.storage import publish_snapshot
from architecture_evidence.threat_jobs import (
    EXPECTED_ROUTE,
    cancel_threat_job,
    reconcile_threat_job,
    start_threat_job,
)
from django.urls import reverse
from django.utils import timezone

pytestmark = [pytest.mark.django_db, pytest.mark.usefixtures("enabled_agent_policies")]


@pytest.fixture
def saved_aws_revision(scans_fixture, create_test_user, monkeypatch):
    monkeypatch.setenv("OSTYA_THREAT_MODELLER_ENABLED", "true")
    monkeypatch.setenv("OSTYA_AGENT_ARTIFACT_BUCKET", "synthetic-fixtures")
    monkeypatch.setenv(
        "OSTYA_THREAT_QUEUE_URL", "https://sqs.eu-west-2.amazonaws.com/fixture"
    )
    scan, *_ = scans_fixture
    scan.provider.connected = True
    scan.provider.save(update_fields=["connected"])
    tenant = str(scan.tenant_id)
    sample = payload_for(scan)
    snapshot = publish_snapshot(tenant, str(scan.pk), sample)
    design = create_design(
        tenant,
        scan.pk,
        create_test_user.pk,
        snapshot_id=snapshot.pk,
        resource_ids=[row["id"] for row in sample["resources"]],
        relationship_ids=[row["id"] for row in sample["relationships"]],
        name="Synthetic order queue",
        goal="Evaluate defensively",
    )
    with rls_transaction(tenant):
        revision = design.revisions.get()
    return tenant, revision


def create_request(client, revision, key, **scope):
    document = {
        "data": {
            "type": "agent-jobs",
            "attributes": {
                "agent_key": "architecture_threat_modeller",
                "mode": "design",
                "scope": {
                    "design_id": str(revision.design_id),
                    "architecture_version_id": str(revision.pk),
                    **scope,
                },
            },
        },
    }
    return client.post(
        reverse("agent-job-list"),
        data=json.dumps(document),
        content_type="application/vnd.api+json",
        HTTP_IDEMPOTENCY_KEY=str(key),
    )


def test_threat_create_is_idempotent_and_cancelled_on_request(
    saved_aws_revision, authenticated_client
):
    tenant, revision = saved_aws_revision
    key = uuid4()
    first = create_request(authenticated_client, revision, key)
    assert first.status_code == 202, first.content
    replay = create_request(authenticated_client, revision, key)
    assert replay.status_code == 202, replay.content
    job_id = first.json()["data"]["id"]
    assert replay.json()["data"]["id"] == job_id
    with rls_transaction(tenant):
        job = AgentJob.objects.get(pk=job_id)
        assert job.revision_digest == revision.digest
        assert (
            job.snapshot_digest
            == revision.payload["graph"]["baseline"]["snapshotDigest"]
        )
    result = authenticated_client.post(
        reverse("agent-job-cancel", kwargs={"pk": job_id})
    )
    assert result.status_code == 200, result.content
    assert result.json()["data"]["attributes"]["state"] == "cancelled"


def test_review_admission_rejects_authority_fields_and_other_tenant_revision(
    saved_aws_revision,
    authenticated_client,
    authenticated_client_for_tenant_factory,
    create_test_user,
    tenants_fixture,
):
    _tenant, revision = saved_aws_revision
    extra = create_request(
        authenticated_client, revision, uuid4(), tenant_id=str(uuid4())
    )
    assert extra.status_code == 400, extra.content
    other = authenticated_client_for_tenant_factory(
        create_test_user, tenants_fixture[1]
    )
    forbidden = create_request(other, revision, uuid4())
    assert forbidden.status_code in (403, 404), forbidden.content


class FakeStorage:
    def __init__(self):
        self.objects = {}
        self.sends = 0

    def dispatch(self, job):
        self.sends += 1
        self.objects["claim"] = {"version": 1}
        return str(uuid4())

    def read(self, job, name):
        return self.objects.get(name)

    def put(self, job, name, content, **kwargs):
        self.objects[name] = content
        return "sealed-version"


@pytest.mark.parametrize("cancel", [False, True])
def test_reconcile_publishes_only_an_active_attempt(
    saved_aws_revision,
    create_test_user,
    monkeypatch,
    cancel,
):
    tenant, revision = saved_aws_revision
    storage = FakeStorage()
    monkeypatch.setattr(
        "architecture_evidence.threat_jobs.ThreatStorage", lambda _job: storage
    )
    monkeypatch.setattr(
        "architecture_evidence.threat_jobs.may_manage_scan", lambda *args: True
    )
    job = start_threat_job(tenant, create_test_user.pk, revision, uuid4())
    reconcile_threat_job(tenant, job.pk)
    assert storage.sends == 1
    storage.objects["candidate"] = {
        "version": 1,
        "inputDigest": job.input_digest,
        "assessment": {"summary": "Limited evidence", "threats": [], "questions": []},
        "provenance": {"route": EXPECTED_ROUTE},
    }
    if cancel:
        cancel_threat_job(tenant, job.pk)
    with rls_transaction(tenant):
        AgentJob.objects.filter(pk=job.pk).update(
            next_reconcile_at=timezone.now() - timedelta(seconds=1)
        )
    reconcile_threat_job(tenant, job.pk)
    with rls_transaction(tenant):
        job.refresh_from_db()
    assert job.state == ("cancelled" if cancel else "partial")
    assert ("report" in storage.objects) is not cancel
    assert storage.sends == 1
