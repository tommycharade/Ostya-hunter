import json
from unittest.mock import Mock
from uuid import uuid4

import pytest
from api.db_utils import rls_transaction
from api.models import CostConnection
from botocore.exceptions import ClientError
from django.urls import reverse

pytestmark = [pytest.mark.django_db, pytest.mark.usefixtures("enabled_agent_policies")]


@pytest.fixture
def account(scans_fixture, monkeypatch):
    provider = scans_fixture[0].provider
    provider.connected = True
    provider.save(update_fields=["connected"])
    monkeypatch.setenv("OSTYA_COST_ARTIFACT_BUCKET", "synthetic-fixtures")
    monkeypatch.setenv("OSTYA_CLOUD_COST_ANALYST_ENABLED", "true")
    monkeypatch.setenv(
        "OSTYA_COST_CONTROLLER_ROLE_ARN", "arn:aws:iam::111111111111:role/controller"
    )
    monkeypatch.setenv("OSTYA_COST_CONTROLLER_EXTERNAL_ID", "a" * 40)
    return provider


def onboard(client, provider, operation, **extra):
    return client.post(
        reverse("agent-job-cost-onboarding"),
        data=json.dumps(
            {
                "data": {
                    "type": "agent-jobs",
                    "attributes": {
                        "provider_id": str(provider.pk),
                        "operation": operation,
                        **extra,
                    },
                }
            }
        ),
        content_type="application/vnd.api+json",
    )


def attributes(response):
    assert response.status_code == 200, response.content
    return response.json()["data"]["attributes"]


def test_setup_is_opt_in_and_server_scoped(account, authenticated_client):
    assert attributes(onboard(authenticated_client, account, "status")) == {
        "state": "off"
    }
    with rls_transaction(str(account.tenant_id)):
        assert not CostConnection.objects.filter(provider=account).exists()
    for name in ["account", "external_id", "role_arn", "tenant_id", "billing_view_arn"]:
        assert (
            onboard(
                authenticated_client, account, "prepare", **{name: "override"}
            ).status_code
            == 400
        )
    result = attributes(onboard(authenticated_client, account, "prepare"))
    assert result == attributes(onboard(authenticated_client, account, "prepare"))
    assert result["state"] == "pending"
    role = result["template"]["Resources"]["BillingReader"]["Properties"]
    trust = role["AssumeRolePolicyDocument"]["Statement"][0]
    assert trust["Principal"] == {"AWS": "arn:aws:iam::111111111111:role/controller"}
    assert role["Policies"][0]["PolicyDocument"]["Statement"] == [
        {"Effect": "Allow", "Action": "ce:GetCostAndUsage", "Resource": "*"}
    ]
    with rls_transaction(str(account.tenant_id)):
        item = CostConnection.objects.get(provider=account)
        assert not item.enabled and item.account == account.uid
        assert item.external_id == trust["Condition"]["StringEquals"]["sts:ExternalId"]
    assert "template" not in attributes(
        onboard(authenticated_client, account, "status")
    )
    assert (
        authenticated_client.get(reverse("agent-job-cost-connections")).json()["data"]
        == []
    )


def denied():
    return ClientError(
        {"Error": {"Code": "AccessDenied", "Message": "private detail"}}, "AssumeRole"
    )


def test_verification_revoke_and_stale_setup(
    account, authenticated_client, monkeypatch
):
    token = attributes(onboard(authenticated_client, account, "prepare"))["setup"]
    client = Mock()
    monkeypatch.setattr(
        "architecture_evidence.billing_onboarding.billing_client", client
    )
    client.return_value.get_cost_and_usage.side_effect = lambda **params: {
        "ResultsByTime": [
            {
                "TimePeriod": params["TimePeriod"],
                "Estimated": False,
                "Total": {"UnblendedCost": {"Amount": "0", "Unit": "USD"}},
            }
        ],
        "ResponseMetadata": {"RequestId": "test"},
    }

    def verify():
        return onboard(authenticated_client, account, "verify", setup=token)

    assert attributes(verify())["error"] == "unsafe-trust"
    client.return_value.get_cost_and_usage.assert_not_called()
    client.side_effect = [denied(), denied(), denied()]
    assert attributes(verify())["error"] == "access-denied"
    client.side_effect = [denied(), denied(), client.return_value]
    assert attributes(verify())["state"] == "enabled"
    assert client.return_value.get_cost_and_usage.call_args.kwargs["Filter"][
        "Dimensions"
    ] == {"Key": "LINKED_ACCOUNT", "Values": [account.uid]}
    assert (
        len(
            authenticated_client.get(reverse("agent-job-cost-connections")).json()[
                "data"
            ]
        )
        == 1
    )
    assert (
        attributes(onboard(authenticated_client, account, "disable", setup=token))[
            "state"
        ]
        == "off"
    )
    assert verify().status_code == 409
    assert (
        attributes(onboard(authenticated_client, account, "prepare"))["setup"] != token
    )
    assert not authenticated_client.get(reverse("agent-job-cost-connections")).json()[
        "data"
    ]


def test_wrong_tenant_or_disconnected_is_hidden(
    account,
    authenticated_client,
    authenticated_client_for_tenant_factory,
    create_test_user,
    tenants_fixture,
):
    other = authenticated_client_for_tenant_factory(
        create_test_user, tenants_fixture[1]
    )
    assert onboard(other, account, "prepare").status_code in (403, 404)
    account.connected = False
    account.save(update_fields=["connected"])
    assert onboard(authenticated_client, account, "prepare").status_code == 404


def test_existing_operator_connection_is_preserved(account, authenticated_client):
    with rls_transaction(str(account.tenant_id)):
        CostConnection.objects.create(
            provider=account,
            tenant_id=account.tenant_id,
            account=account.uid,
            role_arn=f"arn:aws:iam::{account.uid}:role/existing",
            external_id=str(uuid4()),
            enabled=True,
        )
    assert attributes(onboard(authenticated_client, account, "prepare")) == {
        "state": "managed"
    }


@pytest.mark.parametrize("missing", ["manage_billing", "manage_providers"])
def test_setup_requires_both_permissions(
    account, authenticated_client, missing, monkeypatch
):
    from api.models import Role

    probe = Mock()
    monkeypatch.setattr(
        "architecture_evidence.billing_onboarding.billing_client", probe
    )
    with rls_transaction(str(account.tenant_id)):
        assert Role.objects.filter(tenant_id=account.tenant_id, name="admin").update(
            **{missing: False}
        )
    assert onboard(authenticated_client, account, "prepare").status_code == 403
    probe.assert_not_called()


def test_incomplete_controller_fails_closed(account, authenticated_client, monkeypatch):
    monkeypatch.delenv("OSTYA_COST_CONTROLLER_EXTERNAL_ID")
    assert onboard(authenticated_client, account, "prepare").status_code == 404
