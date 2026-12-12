"""Use distinct, bounded clients for billing, report storage, and agent inference."""

import json
import os
import re
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import boto3
from architecture_evidence.agent_storage import attempt_credentials
from architecture_evidence.contract import canonical_bytes
from architecture_evidence.cost_explorer import CostError
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

_REGION = "eu-west-2"
_IO = Config(connect_timeout=2, read_timeout=4, retries={"total_max_attempts": 1})
_RUNTIME_ARN = re.compile(
    r"arn:aws:bedrock-agentcore:([a-z0-9-]+):\d{12}:runtime/[a-zA-Z0-9_-]{1,100}"
)
MAX_REPORT_BYTES = 128 * 1024
MAX_HIGHLIGHTS = 5


def validate_billing_connection(connection):
    role = re.fullmatch(
        r"arn:aws:iam::(\d{12}):role/[A-Za-z0-9_+=,.@/-]{1,492}", connection.role_arn
    )
    if (
        not re.fullmatch(r"\d{12}", connection.account)
        or not role
        or (role[1] != connection.account and not connection.billing_view_arn)
        or not re.fullmatch(r"[A-Za-z0-9_+=,.@:/-]{2,256}", connection.external_id)
        or (
            connection.billing_view_arn
            and not re.fullmatch(
                r"arn:aws:billing::\d{12}:billingview/[a-zA-Z0-9_-]{1,128}",
                connection.billing_view_arn,
            )
        )
    ):
        raise CostError("cost-invalid-scope")


def controller_arn():
    role = os.getenv("OSTYA_COST_CONTROLLER_ROLE_ARN", "")
    path = os.getenv("OSTYA_COST_CONTROLLER_SESSION_FILE", "")
    if path and "OSTYA_COST_CONTROLLER_EXTERNAL_ID" in os.environ:
        return None
    if re.fullmatch(r"arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9_+=,.@/-]+", role) and (
        Path(path).is_absolute()
        or re.fullmatch(
            r"[a-f0-9]{32,64}", os.getenv("OSTYA_COST_CONTROLLER_EXTERNAL_ID", "")
        )
    ):
        return role
    return None


def _mounted_session(path, role):
    # The host publishes a new controller session with atomic rename. Re-read it
    # on each operation and never consult the scanner's default credential chain.
    try:
        payload = json.loads(Path(path).read_bytes())
        if (
            payload["RoleArn"] != role
            or datetime.fromisoformat(payload["Expiration"])
            <= datetime.now(UTC) + timedelta(seconds=90)
            or not all(
                isinstance(payload[k], str) and payload[k]
                for k in ("AccessKeyId", "SecretAccessKey", "SessionToken")
            )
        ):
            raise CostError("cost-access-denied")
        return payload
    except (OSError, KeyError, TypeError, ValueError):
        raise CostError("cost-access-denied") from None


def _controller():
    # Existing operator-managed installations can use their direct workload role.
    if not any(
        name in os.environ
        for name in (
            "OSTYA_COST_CONTROLLER_ROLE_ARN",
            "OSTYA_COST_CONTROLLER_EXTERNAL_ID",
            "OSTYA_COST_CONTROLLER_SESSION_FILE",
        )
    ):
        raise CostError("cost-invalid-scope")
    role = controller_arn()
    if not role:
        raise CostError("cost-invalid-scope")
    if path := os.getenv("OSTYA_COST_CONTROLLER_SESSION_FILE"):
        credentials = _mounted_session(path, role)
    else:
        credentials = boto3.client("sts", region_name=_REGION, config=_IO).assume_role(
            RoleArn=role,
            ExternalId=os.environ["OSTYA_COST_CONTROLLER_EXTERNAL_ID"],
            DurationSeconds=900,
            RoleSessionName="ostya-billing-controller",
        )["Credentials"]
    return boto3.Session(
        aws_access_key_id=credentials["AccessKeyId"],
        aws_secret_access_key=credentials["SecretAccessKey"],
        aws_session_token=credentials["SessionToken"],
    )


def billing_client(connection, *, omit_external_id=False):
    validate_billing_connection(connection)
    view = connection.billing_view_arn
    statements = [
        {"Effect": "Allow", "Action": "ce:GetCostAndUsage", "Resource": view or "*"}
    ]
    if view:
        statements.append(
            {
                "Effect": "Allow",
                "Action": "billing:GetBillingViewData",
                "Resource": view,
            }
        )
    if omit_external_id:
        statements = [{"Effect": "Deny", "Action": "*", "Resource": "*"}]
    credentials = (
        _controller()
        .client("sts", region_name=_REGION, config=_IO)
        .assume_role(
            RoleArn=connection.role_arn,
            **({} if omit_external_id else {"ExternalId": connection.external_id}),
            DurationSeconds=900,
            RoleSessionName="ostya-cost-explorer",
            Policy=json.dumps({"Version": "2012-10-17", "Statement": statements}),
        )["Credentials"]
    )
    return boto3.client(
        "ce",
        region_name="us-east-1",
        config=_IO,
        aws_access_key_id=credentials["AccessKeyId"],
        aws_secret_access_key=credentials["SecretAccessKey"],
        aws_session_token=credentials["SessionToken"],
    )


class CostStorage:
    def __init__(self):
        self.bucket = os.environ["OSTYA_COST_ARTIFACT_BUCKET"]

    def _client(self, job):
        role = os.getenv("OSTYA_COST_WRITER_ROLE_ARN")
        if not role:
            raise CostError("cost-artifact-unavailable")
        credentials = attempt_credentials(
            _controller().client("sts", region_name=_REGION, config=_IO),
            role,
            self.bucket,
            "cost",
            job,
        )
        return boto3.client(
            "s3",
            region_name=_REGION,
            config=_IO,
            aws_access_key_id=credentials["AccessKeyId"],
            aws_secret_access_key=credentials["SecretAccessKey"],
            aws_session_token=credentials["SessionToken"],
        )

    def _object(self, job):
        return {
            "Bucket": self.bucket,
            "Key": f"cost/{job.tenant_id}/{job.pk}/{job.attempt_id}/report.json",
        }

    def put(self, job, report):
        raw = canonical_bytes(report)
        if len(raw) > MAX_REPORT_BYTES:
            raise CostError("cost-query-limit")
        response = self._client(job).put_object(
            **self._object(job),
            IfNoneMatch="*",
            Body=raw,
            ContentType="application/json",
            CacheControl="private, no-store",
        )
        version = response.get("VersionId")
        if not version or version == "null":
            raise CostError("cost-artifact-unavailable")
        return version


def _direction(amount):
    value = Decimal(amount)
    if value > 0:
        return "increase"
    return "decrease" if value < 0 else "unchanged"


def _runtime_projection(report):
    return {
        "schema": 1,
        "trend": _direction(report["delta"]),
        "estimated": any(period["estimated"] for period in report["periods"]),
        "drivers": [
            {"slot": slot, "direction": _direction(row["delta"])}
            for slot, row in enumerate(report["services"][:MAX_HIGHLIGHTS], 1)
            if Decimal(row["delta"])
        ],
    }


def _validated_runtime_output(result, allowed):
    slots, usage = result["slots"], result["usage"]
    if (
        set(result) != {"schema", "slots", "usage"}
        or type(result["schema"]) is not int
        or result["schema"] != 1
        or not isinstance(slots, list)
        or not 1 <= len(slots) <= 3
        or not all(type(slot) is int and slot in allowed for slot in slots)
        or len(set(slots)) != len(slots)
        or set(usage) != {"input_tokens", "output_tokens"}
        or not all(type(n) is int and 0 <= n <= 10_000 for n in usage.values())
    ):
        raise ValueError("Unexpected cost runtime output")
    return {"status": "agentcore", "slots": slots, "usage": usage}


def explain_costs(report, attempt):
    projection = _runtime_projection(report)
    allowed = [row["slot"] for row in projection["drivers"]]
    fallback = {"status": "deterministic", "slots": allowed[:3]}
    arn = os.getenv("OSTYA_COST_AGENT_RUNTIME_ARN", "")
    if not arn or not allowed:
        return fallback
    qualifier = os.getenv("OSTYA_COST_AGENT_RUNTIME_ENDPOINT", "")
    match = _RUNTIME_ARN.fullmatch(arn)
    if not match or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,47}", qualifier):
        return {**fallback, "status": "runtime-unavailable"}
    try:
        runtime = boto3.client(
            "bedrock-agentcore",
            region_name=match[1],
            config=Config(
                connect_timeout=2, read_timeout=27, retries={"total_max_attempts": 1}
            ),
        )
        response = runtime.invoke_agent_runtime(
            agentRuntimeArn=arn,
            qualifier=qualifier,
            runtimeSessionId=str(attempt),
            contentType="application/json",
            accept="application/json",
            payload=canonical_bytes(projection),
        )
        body = response["response"]
        try:
            if response.get("statusCode") != 200:
                raise ValueError("Runtime could not complete the explanation")
            raw = body.read(4097)
        finally:
            body.close()
        if len(raw) > 4096:
            raise ValueError("Cost runtime output is too large")
        return _validated_runtime_output(json.loads(raw), set(allowed))
    except (
        BotoCoreError,
        ClientError,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
    ):
        return {**fallback, "status": "runtime-unavailable"}
