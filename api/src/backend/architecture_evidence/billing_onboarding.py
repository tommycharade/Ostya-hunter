"""Bind Cloud Cost Analyst to an already connected AWS account."""

import hashlib
import secrets
from copy import copy

from api.exceptions import ConflictException
from api.models import CostConnection, Provider
from architecture_evidence.cost_explorer import CostError, verify_cost_access
from architecture_evidence.cost_transport import billing_client, controller_arn
from botocore.exceptions import BotoCoreError, ClientError
from django.db import transaction
from rest_framework.exceptions import NotFound


def _template(connection, controller):
    trust = {
        "Effect": "Allow",
        "Principal": {"AWS": controller},
        "Action": "sts:AssumeRole",
        "Condition": {"StringEquals": {"sts:ExternalId": connection.external_id}},
    }
    policy = {
        "PolicyName": "OstyaReadCostExplorer",
        "PolicyDocument": {
            "Version": "2012-10-17",
            "Statement": [
                {"Effect": "Allow", "Action": "ce:GetCostAndUsage", "Resource": "*"}
            ],
        },
    }
    return {
        "AWSTemplateFormatVersion": "2010-09-09",
        "Description": f"Ostya Cloud Cost Analyst for AWS account {connection.account}",
        "Resources": {
            "BillingReader": {
                "Type": "AWS::IAM::Role",
                "Properties": {
                    "RoleName": connection.role_arn.rsplit("/", 1)[1],
                    "Path": "/ostya-hunter/billing/",
                    "AssumeRolePolicyDocument": {
                        "Version": "2012-10-17",
                        "Statement": [trust],
                    },
                    "Policies": [policy],
                },
            }
        },
    }


def _external_id():
    return "ostya-cost-" + secrets.token_hex(32)


def _probe(connection):
    # A customer who removed the trust condition must not pass verification.
    wrong = copy(connection)
    wrong.external_id = _external_id()
    try:
        for opts in ({}, {"omit_external_id": True}):
            try:
                billing_client(wrong, **opts)
            except ClientError as error:
                if error.response["Error"]["Code"] != "AccessDenied":
                    raise
            else:
                return "unsafe-trust"
        verify_cost_access(billing_client(connection), connection.account)
    except ClientError as error:
        if error.response["Error"]["Code"] in {
            "AccessDenied",
            "AccessDeniedException",
            "UnauthorizedOperation",
        }:
            return "access-denied"
        return "unavailable"
    except (CostError, BotoCoreError, KeyError, IndexError, TypeError):
        return "unavailable"
    return None


@transaction.atomic
def onboard(tenant, providers, provider_id, operation, setup=None):
    controller = controller_arn()
    if not controller:
        raise NotFound()
    provider = (
        Provider.objects.select_for_update()
        .filter(
            pk=provider_id,
            pk__in=providers,
            tenant_id=tenant,
            connected=True,
            provider=Provider.ProviderChoices.AWS,
            is_deleted=False,
            uid__regex=r"^[0-9]{12}$",
        )
        .first()
    )
    if not provider:
        raise NotFound()
    connection = (
        CostConnection.objects.select_for_update()
        .filter(tenant_id=tenant, provider=provider)
        .first()
    )
    arn = f"arn:aws:iam::{provider.uid}:role/ostya-hunter/billing/OstyaBilling-{provider.pk.hex}"
    if connection and (
        connection.account != provider.uid
        or connection.role_arn != arn
        or connection.billing_view_arn
    ):
        return {"state": "managed"}
    if operation == "prepare" and (not connection or not connection.external_id):
        connection, _ = CostConnection.objects.update_or_create(
            tenant_id=tenant,
            provider=provider,
            defaults={
                "role_arn": arn,
                "account": provider.uid,
                "enabled": False,
                "external_id": _external_id(),
            },
        )
    if not connection or not connection.external_id:
        if operation in {"verify", "disable"}:
            raise ConflictException("Billing setup changed.")
        return {"state": "off"}
    version = hashlib.sha256(
        f"{controller}/{connection.external_id}".encode()
    ).hexdigest()
    if operation in {"verify", "disable"} and setup != version:
        raise ConflictException("Billing setup changed.")
    if operation == "disable":
        connection.enabled = False
        connection.external_id = ""
        connection.save(update_fields=["enabled", "external_id"])
        return {"state": "off"}
    result = {"setup": version}
    if operation == "verify":
        error = _probe(connection)
        if error:
            result["error"] = error
        connection.enabled = not error
        connection.save(update_fields=["enabled"])
    result["state"] = "enabled" if connection.enabled else "pending"
    if operation == "prepare" and not connection.enabled:
        result["template"] = _template(connection, controller)
    return result
