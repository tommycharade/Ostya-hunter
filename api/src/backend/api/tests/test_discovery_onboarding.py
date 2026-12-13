"""Synthetic inventory and consent. No AWS credentials, calls or customer data."""

import json
from datetime import timedelta
from unittest.mock import patch
from uuid import uuid4

import pytest
from api.models import DiscoverySource, Resource, ResourceScanSummary, fernet
from django.urls import reverse
from django.utils import timezone

from .test_discovery import grant_admin

pytestmark = pytest.mark.django_db


@pytest.fixture
def inventory(authenticated_client, tenants_fixture, scans_fixture, monkeypatch):
    grant_admin(tenants_fixture[0])
    monkeypatch.setenv("DISCOVERY_PROCESSING_ACCOUNT", "111111111111")
    scan = scans_fixture[0]
    provider = scan.provider
    provider.connected = True
    provider.uid = "222222222222"
    provider.save()
    scan.completed_at = timezone.now()
    scan.save()

    def add(name="fixture-bucket", logs=False):
        uid = (
            f"arn:aws:logs:eu-west-2:{provider.uid}:log-group:{name}:*"
            if logs
            else "arn:aws:s3:::" + name
        )
        obj = Resource.objects.create(
            tenant_id=provider.tenant_id,
            provider=provider,
            name="Never disclose unrelated metadata",
            uid=uid,
            region="eu-west-2",
            service="cloudwatch" if logs else "s3",
            type="AwsLogsLogGroup" if logs else "AwsS3Bucket",
        )
        ResourceScanSummary.objects.create(
            tenant_id=obj.tenant_id,
            resource_id=obj.pk,
            scan_id=scan.id,
            service=obj.service,
            region=obj.region,
            resource_type=obj.type,
        )
        return obj

    return add(), add("/synthetic/test", True), scan, add


def send(client, action, **attrs):
    return client.post(
        reverse("discovery-" + action),
        json.dumps({"data": {"type": "discovery-sources", "attributes": attrs}}),
        content_type="application/vnd.api+json",
    )


def attrs(result):
    assert result.status_code == 200, result.content
    assert "no-store" in result.headers["Cache-Control"]
    return result.json()["data"]["attributes"]


def proposal(client, obj, **changes):
    values = {"asset": str(obj.pk), "mode": "prefix", "selector": "approved/"}
    return send(client, "prepare", **{**values, **changes})


def approve(client, prepared):
    return send(
        client,
        "approve",
        ticket=prepared["ticket"],
        digest=prepared["digest"],
        consent=True,
    )


def test_candidates_are_inventory_only(authenticated_client, inventory):
    bucket, group, scan, add = inventory
    path = reverse("discovery-candidates")
    with patch("boto3.client", side_effect=AssertionError("No AWS client")):
        page = authenticated_client.get(path + "?page[size]=1")
        assert page.status_code == 200
        assert page.json()["meta"]["next"]
        first = page.json()["data"][0]
        second = authenticated_client.get(path + "?page[size]=1&page[number]=2").json()[
            "data"
        ][0]
        assert {first["id"], second["id"]} == {str(bucket.id), str(group.id)}
        match = authenticated_client.get(path + "?filter[search]=synthetic")
        assert len(match.json()["data"]) == 1
        assert match.json()["data"][0]["attributes"]["name"] == "/synthetic/test"
        assert "Never disclose" not in match.content.decode()
        assert not DiscoverySource.objects.exists()
        assert authenticated_client.get(path + "?page[size]=0").status_code == 400
        assert authenticated_client.get(path + "?page[number]=oops").status_code == 400
        scan.completed_at = timezone.now() - timedelta(days=2)
        scan.save()
        assert all(
            r["attributes"]["reason"]
            for r in authenticated_client.get(path).json()["data"]
        )
        assert proposal(authenticated_client, bucket).status_code == 400


@pytest.mark.parametrize(
    "values",
    [
        {"selector": ""},
        {"selector": "*"},
        {"kms": "arn:aws:kms:eu-west-2:222222222222:key/"},
        {"selector": "x?/"},
        {"selector": "x/../"},
        {"selector": " x/"},
        {"selector": "root"},
        {"mode": "version"},
        {"mode": "version", "version": "null"},
        {"mode": "logs"},
        {"version": "v1"},
        {"kms": "arn:aws:kms:eu-west-1:222222222222:key/" + str(uuid4())},
        {"kms": "arn:aws:kms:eu-west-2:333333333333:key/" + str(uuid4())},
        {"worker": "not-approved"},
        {"account": "333333333333"},
    ],
)
def test_rejects_wider_or_ambiguous_scope(authenticated_client, inventory, values):
    assert proposal(authenticated_client, inventory[0], **values).status_code == 400
    assert not DiscoverySource.objects.exists()


def test_approval_is_bound_inert_and_revocable(authenticated_client, inventory):
    bucket, group, scan, _ = inventory
    client = authenticated_client
    from api.models import DiscoveryGrant, DiscoveryRuntime

    with patch("boto3.client", side_effect=AssertionError("No AWS client")):
        p = attrs(proposal(client, bucket))
        assert "approved/" in p["template"]
        assert not DiscoverySource.objects.exists()
        assert approve(client, {**p, "digest": "a" * 64}).status_code == 400
        assert (
            send(
                client, "approve", ticket=p["ticket"], digest=p["digest"], consent=False
            ).status_code
            == 400
        )
        first = attrs(approve(client, p))
        assert first == attrs(approve(client, p))
        source = DiscoverySource.objects.get()
        assert first["source"] == str(source.pk)
        assert (
            not source.enabled
            and not source.validated
            and not source.schedule
            and source.grant_pending
        )
        assert not source.runs.exists() and not DiscoveryRuntime.objects.exists()
        grant = DiscoveryGrant.objects.get()
        assert grant.source_id == source.pk and grant.revision == 1
        assert b"approved/" not in bytes(grant.sealed)
        assert "approved/" not in client.get(reverse("discovery-list")).content.decode()
        assert (
            client.post(
                reverse("discovery-validate", args=[source.id]),
                json.dumps(
                    {
                        "data": {
                            "type": "discovery-sources",
                            "attributes": {"key": str(uuid4())},
                        }
                    }
                ),
                content_type="application/vnd.api+json",
            ).status_code
            == 403
        )
        assert not source.runs.exists()
        assert (
            attrs(send(client, "disconnect", source=str(source.pk)))["state"]
            == "revoking"
        )
        assert approve(client, p).status_code == 400
        assert not source.runs.exists()
        source.refresh_from_db()
        assert source.grant_pending


def test_review_expires_or_changes(authenticated_client, inventory, monkeypatch):
    bucket, group, scan, _ = inventory
    client = authenticated_client
    p = attrs(proposal(client, bucket))
    monkeypatch.setenv(
        "DISCOVERY_TENANT_CONTROLS",
        json.dumps({str(bucket.tenant_id): {"retention_days": 20}}),
    )
    assert approve(client, p).status_code == 400
    monkeypatch.delenv("DISCOVERY_TENANT_CONTROLS")
    with patch(
        "data_discovery.onboarding.timezone.now",
        return_value=timezone.now() + timedelta(minutes=16),
    ):
        assert approve(client, p).status_code == 400
    bucket.uid = "arn:aws:s3:::other"
    bucket.save()
    assert approve(client, p).status_code == 400
    assert not DiscoverySource.objects.exists()


@pytest.mark.parametrize("mode", ["prefix", "version", "logs"])
def test_policy_snapshot(authenticated_client, inventory, mode):
    bucket, group, *_ = inventory
    logs = mode == "logs"
    key = "arn:aws:kms:eu-west-2:222222222222:key/" + str(uuid4())
    params = {
        "mode": mode,
        "selector": ""
        if logs
        else "approved/test.csv"
        if mode == "version"
        else "approved/",
        "version": "only.v1" if mode == "version" else "",
        "kms": "" if logs else key,
    }
    review = attrs(proposal(authenticated_client, group if logs else bucket, **params))
    doc = json.loads(review["template"])
    assert "Parameters" not in doc and list(doc["Resources"]) == ["Reader"]
    role = doc["Resources"]["Reader"]["Properties"]
    (trust,) = role["AssumeRolePolicyDocument"]["Statement"]
    assert trust["Principal"]["AWS"].startswith(
        "arn:aws:iam::111111111111:role/OstyaDiscoveryWorker-"
    )
    assert len(trust["Condition"]["StringEquals"]["sts:ExternalId"]) == 32
    rules = role["Policies"][0]["PolicyDocument"]["Statement"]
    if logs:
        assert rules == [
            {
                "Effect": "Allow",
                "Action": "logs:FilterLogEvents",
                "Resource": "arn:aws:logs:eu-west-2:222222222222:log-group:/synthetic/test:*",
            }
        ]
    else:
        kms = rules.pop()
        assert kms["Resource"] == key and kms["Action"] == "kms:Decrypt"
        assert (
            kms["Condition"]["StringEquals"]["kms:ViaService"]
            == "s3.eu-west-2.amazonaws.com"
        )
        if mode == "version":
            assert rules == [
                {
                    "Action": "s3:GetObjectVersion",
                    "Effect": "Allow",
                    "Resource": "arn:aws:s3:::fixture-bucket/approved/test.csv",
                    "Condition": {
                        "StringEquals": {
                            "s3:ResourceAccount": "222222222222",
                            "s3:VersionId": "only.v1",
                        }
                    },
                }
            ]
        else:
            listing, read = rules
            assert (
                listing["Action"] == "s3:ListBucket"
                and listing["Condition"]["StringEquals"]["s3:prefix"] == "approved/"
            )
            assert read["Action"] == ["s3:GetObject", "s3:GetObjectVersion"]
            assert read["Resource"] == "arn:aws:s3:::fixture-bucket/approved/*"


def test_foreign_and_unavailable_inventory(
    authenticated_client, inventory, tenants_fixture, monkeypatch
):
    bucket, group, scan, add = inventory
    client = authenticated_client
    path = reverse("discovery-candidates")
    assert proposal(client, bucket, asset=str(uuid4())).status_code == 404
    group.uid = group.uid.replace("222222222222", "444444444444")
    group.save()
    assert proposal(client, group, mode="logs", selector="").status_code == 400
    bucket.region = "eu-west-1"
    bucket.save()
    assert proposal(client, bucket).status_code == 400
    monkeypatch.delenv("DISCOVERY_PROCESSING_ACCOUNT")
    assert proposal(client, add("another-bucket")).status_code == 400
    scan.provider.connected = False
    scan.provider.save()
    assert client.get(path).json()["data"] == []
    assert proposal(client, bucket).status_code == 404


def test_pending_revocation_blocks_reapproval_and_legacy_import_is_idempotent(
    authenticated_client, inventory
):
    from api.models import DiscoveryGrant
    from data_discovery.lifecycle import retired_binding
    from data_discovery.registry import archive
    from django.core.management.base import CommandError

    bucket = inventory[0]
    client = authenticated_client
    p = attrs(proposal(client, bucket))
    attrs(approve(client, p))
    source = DiscoverySource.objects.get()
    tenant = source.tenant_id
    with pytest.raises(CommandError):
        retired_binding(tenant, str(source.binding), "confirm-revoked")
    attrs(send(client, "disconnect", source=str(source.pk)))
    with pytest.raises(CommandError):
        retired_binding(tenant, str(source.binding), "confirm-revoked")
    assert approve(client, p).status_code == 400
    assert DiscoverySource.objects.get().grant_pending
    old = DiscoverySource.objects.create(
        tenant_id=tenant,
        resource=bucket,
        binding=uuid4(),
        scope={"kind": "s3"},
        enabled=False,
    )
    for _ in range(2):
        archive(tenant, old.binding)
    assert DiscoveryGrant.objects.get(source=old).state == "historical"
    assert DiscoveryGrant.objects.count() == 2
    assert not DiscoverySource.objects.filter(enabled=True).exists()
    assert not DiscoverySource.objects.filter(schedule__isnull=False).exists()


def test_managed_resolver_is_pinned_and_tenant_scoped(authenticated_client, inventory):
    from api.db_utils import rls_transaction
    from api.models import DiscoveryGrant, DiscoveryRuntime
    from data_discovery.registry import resolve
    from django.db import connection
    from rest_framework.exceptions import ValidationError

    bucket = inventory[0]
    attrs(approve(authenticated_client, attrs(proposal(authenticated_client, bucket))))
    grant = DiscoveryGrant.objects.get()
    tenant = grant.tenant_id

    def revision(n):
        return DiscoveryRuntime.objects.create(
            tenant_id=tenant,
            grant=grant,
            revision=n,
            release=fernet.encrypt(
                json.dumps(
                    {"runtime": {"approval": {"plan": {"parameters": {}}}}}
                ).encode()
            ),
            cluster="arn:aws:ecs:eu-west-2:111111111111:cluster/synthetic",
            machine="arn:aws:states:eu-west-2:111111111111:stateMachine:synthetic",
            schedule="arn:aws:scheduler:eu-west-2:111111111111:schedule/default/synthetic",
            definition="arn:aws:ecs:eu-west-2:111111111111:task-definition/test:"
            + str(n),
            digest="sha256:" + "b" * 64,
            secret_arn=f"arn:aws:secretsmanager:eu-west-2:111111111111:secret:ostya/discovery/{grant.pk}/controller-abc123",
            secret_version=uuid4().hex,
            expires=timezone.now() + timedelta(minutes=15),
        )

    r = revision(1)
    keys = {k: uuid4().hex for k in ("locator_key", "worker_key", "schedule_key")}

    def load(arn, version):
        assert (arn, version) == (r.secret_arn, r.secret_version)
        return keys

    pair = resolve(tenant, grant.pk, load)
    assert pair["worker_key"] == keys["worker_key"] and pair["prefix"] == "approved/"
    assert not grant.source.enabled
    with pytest.raises(ValidationError):
        resolve(uuid4(), grant.id, load)
    with pytest.raises(ValidationError):
        resolve(tenant, grant.id, lambda *args: {})
    with (
        patch(
            "data_discovery.registry.timezone.now",
            return_value=timezone.now() + timedelta(hours=1),
        ),
        pytest.raises(ValidationError),
    ):
        resolve(tenant, grant.id, load)
    r = revision(2)
    pair = resolve(tenant, grant.pk, load)
    assert pair["definition"] == r.definition
    check_managed_callback(authenticated_client, grant, pair, load, r)
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL ROLE test")
        try:
            with rls_transaction(str(uuid4())):
                assert (
                    not DiscoveryGrant.objects.exists()
                    and not DiscoveryRuntime.objects.exists()
                )
            with rls_transaction(str(tenant)):
                assert (
                    DiscoveryGrant.objects.count() == 1
                    and DiscoveryRuntime.objects.count() == 2
                )
                cursor.execute(
                    "SELECT has_table_privilege(current_user,'api_discoveryruntime','UPDATE')"
                )
                assert cursor.fetchone() == (False,)
        finally:
            cursor.execute("RESET ROLE")
    attrs(send(authenticated_client, "disconnect", source=str(grant.source_id)))
    with pytest.raises(ValidationError):
        resolve(tenant, grant.pk, load)


def check_managed_callback(client, grant, binding, loader, runtime):
    import hmac
    import time

    from data_discovery.bindings import approved_scope
    from data_discovery.registry import callback_route
    from django.test import override_settings

    route = callback_route(grant, runtime)

    def deliver(token, key):
        stamp = str(int(time.time()))
        body = json.dumps(
            {
                "op": "schedule",
                "arn": binding["schedule"],
                "time": timezone.now().isoformat(),
            }
        ).encode()
        mac = hmac.digest(key.encode(), stamp.encode() + b"." + body, "sha256").hex()
        return client.post(
            reverse("discovery-managed", kwargs={"binding": grant.pk}),
            body,
            content_type="application/json",
            HTTP_DISCOVERY_TIME=stamp,
            HTTP_DISCOVERY_SIGNATURE=mac,
            HTTP_DISCOVERY_ROUTE=token,
        ).status_code

    source = grant.source
    with patch("data_discovery.registry.load_secret", side_effect=loader) as read:
        assert deliver(route, binding["schedule_key"]) == 403
        read.assert_not_called()
        # Simulate a verified source only in this disposable database.
        source.enabled = source.validated = True
        source.controller_seen = timezone.now()
        source.scope = approved_scope(binding, source.resource)
        source.save()
        assert deliver(route, binding["schedule_key"]) == 403
        read.assert_not_called()
        with override_settings(DISCOVERY_MANAGED_EXECUTION=True):
            assert deliver("", binding["schedule_key"]) == 403
            assert deliver("tampered" + route, binding["schedule_key"]) == 403
            read.assert_not_called()
            assert deliver(route, binding["worker_key"]) == 403
            assert deliver(route, binding["schedule_key"]) == 403
            assert not source.runs.exists()
            prior = grant.runtimes.get(revision=1)
            read.reset_mock()
            assert deliver(callback_route(grant, prior), binding["schedule_key"]) == 403
            read.assert_not_called()


def test_provider_access_change_blocks_prepared_decision(
    authenticated_client, inventory
):
    from api.models import AgentPolicy, Role

    bucket = inventory[0]
    client = authenticated_client
    prepared = attrs(proposal(client, bucket))
    admin = Role.objects.get(tenant_id=bucket.tenant_id, name="admin")
    admin.unlimited_visibility = False
    admin.save()
    assert client.get(reverse("discovery-candidates")).json()["data"] == []
    assert approve(client, prepared).status_code == 404
    admin.unlimited_visibility = True
    admin.save()
    policy = AgentPolicy.objects.get(tenant_id=bucket.tenant_id)
    policy.discovery["configure"] = []
    policy.save()
    assert approve(client, prepared).status_code == 403
    assert not DiscoverySource.objects.exists()


def test_approval_must_match_the_original_actor_and_tenant(
    authenticated_client, inventory
):
    from api.models import Provider
    from data_discovery.onboarding import approve as decide
    from rest_framework.exceptions import ValidationError

    bucket = inventory[0]
    p = attrs(proposal(authenticated_client, bucket))
    attrs_in = {"ticket": p["ticket"], "digest": p["digest"], "consent": True}
    for tenant in (bucket.tenant_id, uuid4()):
        with pytest.raises(ValidationError):
            decide(tenant, Provider.objects.all(), uuid4(), attrs_in)
    assert not DiscoverySource.objects.exists()


def test_approved_template_is_recoverable_only_by_the_author(
    authenticated_client, inventory
):
    from api.models import DiscoveryGrant

    bucket = inventory[0]
    client = authenticated_client
    proposal_data = attrs(proposal(client, bucket))
    source = attrs(approve(client, proposal_data))["source"]
    url = reverse("discovery-approval", args=[source])
    saved = attrs(client.get(url))
    assert saved == {
        "template": proposal_data["template"],
        "digest": proposal_data["digest"],
    }
    assert "approved/" not in client.get(reverse("discovery-export")).content.decode()
    original = DiscoveryGrant.objects.get()
    DiscoveryGrant.objects.filter(pk=original.pk).update(actor=uuid4())
    assert client.get(url).status_code == 404
    DiscoveryGrant.objects.filter(pk=original.pk).update(actor=original.actor)
    attrs(send(client, "disconnect", source=source))
    assert client.get(url).status_code == 404


def test_candidate_log_arn_deduplication_and_type_check(
    authenticated_client, inventory
):
    bucket, group, scan, _ = inventory
    other = Resource.objects.create(
        tenant_id=group.tenant_id,
        provider=group.provider,
        uid=group.uid.removesuffix(":*"),
        name=group.name,
        service=group.service,
        region=group.region,
        type=group.type,
    )
    ResourceScanSummary.objects.create(
        tenant_id=group.tenant_id,
        scan_id=scan.pk,
        resource_id=other.id,
        region=other.region,
        service=other.service,
        resource_type=other.type,
    )
    response = authenticated_client.get(reverse("discovery-candidates"))
    assert len(response.json()["data"]) == 2
    bucket.type = "AwsS3Object"
    bucket.save()
    assert proposal(authenticated_client, bucket).status_code == 400


def test_controller_reads_only_the_expected_version():
    from data_discovery.registry import load_secret

    with patch("boto3.client") as client:
        read = client.return_value.get_secret_value
        arn = "arn:aws:secretsmanager:eu-west-2:111111111111:secret:fixture-abc123"
        version = uuid4().hex
        read.return_value = {"ARN": arn, "VersionId": version, "SecretString": "{}"}
        assert load_secret(arn, version) == {}
        read.assert_called_once_with(SecretId=arn, VersionId=version)
        with pytest.raises(ValueError):
            load_secret(arn, uuid4().hex)
