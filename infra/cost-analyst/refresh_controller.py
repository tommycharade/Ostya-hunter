"""Publish only the short-lived Cost Analyst controller session to a private mount."""

import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

import boto3


def refresh():
    role = os.environ["OSTYA_COST_CONTROLLER_ROLE_ARN"]
    target = Path(os.environ["OSTYA_COST_CONTROLLER_SESSION_FILE"])
    session = boto3.Session(region_name="eu-west-2")
    source = session.get_credentials()
    if not source or source.method != "iam-role":
        raise RuntimeError("EC2 instance profile required")
    sts = session.client("sts")
    if (
        sts.get_caller_identity()["Arn"]
        != os.environ["OSTYA_EXPECTED_INSTANCE_IDENTITY"]
    ):
        raise RuntimeError("Unexpected EC2 instance identity")
    result = sts.assume_role(
        RoleArn=role,
        RoleSessionName="ostya-hunter-cost-controller",
        ExternalId=os.environ["OSTYA_COST_CONTROLLER_EXTERNAL_ID"],
        DurationSeconds=1800,
    )["Credentials"]
    result["RoleArn"] = role
    result["Expiration"] = result["Expiration"].isoformat()
    with NamedTemporaryFile(dir=target.parent, mode="w", delete=False) as handle:
        tmp = Path(handle.name)
        try:
            json.dump(result, handle)
            handle.flush()
            os.fsync(handle.fileno())
            tmp.replace(target)
        finally:
            tmp.unlink(missing_ok=True)
    print("Renewed billing controller session until", result["Expiration"])


if __name__ == "__main__":
    refresh()
