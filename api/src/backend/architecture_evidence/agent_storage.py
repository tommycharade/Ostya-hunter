"""Short-lived AWS sessions intersected with the controller's own IAM permissions."""

import json
import re
from uuid import UUID

FAMILIES = {"cost", "remediation", "jobs"}


def session_policy(bucket, family, job):
    if family not in FAMILIES or not re.fullmatch(
        r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]", bucket
    ):
        raise ValueError("Invalid report destination")
    ids = "/".join(
        str(UUID(str(value))) for value in (job.tenant_id, job.pk, job.attempt_id)
    )
    prefix = f"arn:aws:s3:::{bucket}/{family}/{ids}/"
    actions = ["s3:PutObject"]
    if family != "cost":
        actions += ["s3:GetObject", "s3:GetObjectVersion"]
    statements = [
        {
            "Effect": "Allow",
            "Action": actions,
            "Resource": prefix + ("report.json" if family == "cost" else "*"),
        }
    ]
    # All controller permissions remain bounded by the role's resource-specific policy.
    extras = {
        "jobs": ["sqs:SendMessage", "kms:GenerateDataKey", "kms:Decrypt"],
        "remediation": [
            "ecs:RunTask",
            "ecs:ListTasks",
            "ecs:DescribeTasks",
            "ecs:StopTask",
            "iam:PassRole",
            "kms:GenerateDataKey",
            "kms:Decrypt",
        ],
    }
    if family in extras:
        statements.append(
            {"Effect": "Allow", "Action": extras[family], "Resource": "*"}
        )
    if family == "jobs":
        statements.append(
            {
                "Effect": "Allow",
                "Action": ["s3:ListBucket"],
                "Resource": f"arn:aws:s3:::{bucket}",
                "Condition": {"StringLike": {"s3:prefix": f"{family}/{ids}/*"}},
            }
        )
    return json.dumps(
        {"Version": "2012-10-17", "Statement": statements}, separators=(",", ":")
    )


def attempt_credentials(sts, role, bucket, family, job):
    if not role:
        raise ValueError("Missing dedicated storage role")
    return sts.assume_role(
        RoleArn=role,
        RoleSessionName=f"ostya-{family}-{job.attempt_id}",
        DurationSeconds=900,
        Policy=session_policy(bucket, family, job),
    )["Credentials"]
