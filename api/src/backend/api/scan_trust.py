"""Bind AWS delegated scans to a provider and reject permissive trust."""

import re
from uuid import uuid4

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from rest_framework.exceptions import ValidationError


def bound_role(provider, credentials):
    if provider.provider != "aws" or not credentials.get("role_arn"):
        return credentials
    role = re.fullmatch(
        r"arn:(aws|aws-us-gov|aws-cn):iam::([0-9]{12}):role/[a-zA-Z0-9+=,.@_/-]{1,512}",
        credentials["role_arn"],
    )
    expected = str(provider.tenant_id)
    if (
        not role
        or role[2] != provider.uid
        or credentials.get("external_id") != expected
    ):
        raise ValidationError(
            "Reconnect this account using its organisation's AWS template."
        )
    return {**credentials, "external_id": expected}


def verified_role(provider, credentials):
    bound = bound_role(provider, credentials)
    if provider.provider != "aws" or not bound.get("role_arn"):
        return bound
    partition = bound["role_arn"].split(":")[1]
    region = {
        "aws": "eu-west-1",
        "aws-us-gov": "us-gov-west-1",
        "aws-cn": "cn-north-1",
    }[partition]
    try:
        sts = boto3.client(
            "sts",
            region_name=region,
            config=Config(
                connect_timeout=2, read_timeout=4, retries={"total_max_attempts": 1}
            ),
            **{
                k: bound[k]
                for k in (
                    "aws_access_key_id",
                    "aws_secret_access_key",
                    "aws_session_token",
                )
                if k in bound
            },
        )
        for negative in ({}, {"ExternalId": str(uuid4())}):
            try:
                sts.assume_role(
                    RoleArn=bound["role_arn"],
                    RoleSessionName=bound.get("role_session_name", "ProwlerSession"),
                    DurationSeconds=bound.get("session_duration", 900),
                    **negative,
                )
            except ClientError as error:
                if error.response.get("Error", {}).get("Code") == "AccessDenied":
                    continue
                raise
            raise ValidationError("AWS must require the organisation's external ID.")
    except (ClientError, BotoCoreError):
        raise ValidationError("AWS role trust could not be verified.") from None
    return bound
