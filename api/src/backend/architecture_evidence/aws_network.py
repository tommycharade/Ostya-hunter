"""Capture a bounded AWS network projection from the active scan session."""

from datetime import UTC, datetime

from architecture_evidence.contract import (
    content_digest,
    relationship_id,
    resource_id,
    validate_snapshot,
)
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

_LIMIT = 200
_READS = (
    ("vpc", "describe_vpcs", "DescribeVpcs", "Vpcs", "VpcId"),
    ("subnet", "describe_subnets", "DescribeSubnets", "Subnets", "SubnetId"),
)
_CLIENT_CONFIG = Config(
    connect_timeout=4, read_timeout=6, retries={"total_max_attempts": 1}
)
_PERMISSION_ERRORS = {
    "AccessDenied",
    "AccessDeniedException",
    "AuthFailure",
    "UnauthorizedOperation",
}


def _timestamp():
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def _read(page_client, operation, key):
    try:
        paginator = page_client.get_paginator(operation)
        pages = paginator.paginate(
            PaginationConfig={"PageSize": _LIMIT, "MaxItems": _LIMIT + 1}
        )
        records = [item for page in pages for item in page[key]]
    except ClientError as error:
        code = error.response["Error"]["Code"]
        return ("denied" if code in _PERMISSION_ERRORS else "failed"), []
    except BotoCoreError:
        return "failed", []
    return ("collected" if records else "empty"), records


def capture_aws_network(
    session,
    scan_id,
    connection_id,
    account,
    regions,
    *,
    checks=None,
    resource_scoped=False,
):
    """Snapshot VPC placement without keeping AWS tags or credentials."""
    regions = sorted(set(regions))
    snapshot = {
        "schemaVersion": 1,
        "source": {
            "scanId": str(scan_id),
            "connectionId": str(connection_id),
            "accountId": account,
            "cloud": "aws",
            "mode": "scoped" if checks or resource_scoped else "full",
            "regions": regions,
            "services": ["ec2"],
            "checks": sorted(set(checks or [])),
        },
        "window": {"startedAt": _timestamp(), "endedAt": None},
        "coverage": [],
        "resources": [],
        "relationships": [],
        "evidence": [],
        "gaps": [],
    }

    for region in regions:
        client = (
            None
            if resource_scoped
            else session.client("ec2", region_name=region, config=_CLIENT_CONFIG)
        )
        vpcs: dict[str, str] = {}
        for kind, operation, operation_name, key, native_key in _READS:
            read = {
                "id": f"{region}-{kind}",
                "region": region,
                "service": "ec2",
                "source": "provider",
                "operation": operation_name,
                "status": "skipped",
            }
            snapshot["coverage"].append(read)
            if client is None:
                continue

            read["status"], records = _read(client, operation, key)
            if read["status"] in {"collected", "empty"}:
                read["count"] = min(len(records), _LIMIT)
            if len(records) > _LIMIT:
                snapshot["gaps"].append(
                    {"readId": read["id"], "reason": "coverage-limit"}
                )

            records = {record[native_key]: record for record in records[:_LIMIT]}
            for native_id, row in sorted(records.items()):
                if row.get("OwnerId", account) != account:
                    continue
                identity = resource_id("aws", account, region, "ec2", kind, native_id)
                placement = {}
                if kind == "vpc":
                    vpcs[native_id] = identity
                elif zone := row.get("AvailabilityZone"):
                    placement["zone"] = zone

                parent = vpcs.get(row.get("VpcId")) if kind == "subnet" else None
                if parent:
                    placement["vpc"] = parent
                elif kind == "subnet":
                    snapshot["gaps"].append(
                        {
                            "readId": read["id"],
                            "reason": "unresolved-target",
                            "source": identity,
                            "target": row["VpcId"],
                        }
                    )

                fact_id = "f-" + content_digest([read["id"], identity])
                snapshot["evidence"].append(
                    {
                        "id": fact_id,
                        "readId": read["id"],
                        "digest": content_digest(
                            {"nativeId": native_id, "placement": placement}
                        ),
                    }
                )
                snapshot["resources"].append(
                    {
                        "id": identity,
                        "accountId": account,
                        "region": region,
                        "service": "ec2",
                        "kind": kind,
                        "nativeId": native_id,
                        "evidence": [fact_id],
                        "placement": placement,
                    }
                )
                if parent:
                    qualifier = "vpc-membership"
                    snapshot["relationships"].append(
                        {
                            "id": relationship_id(
                                identity, parent, "placement", qualifier
                            ),
                            "source": identity,
                            "target": parent,
                            "kind": "placement",
                            "qualifier": qualifier,
                            "evidence": [fact_id],
                        }
                    )

    snapshot["window"]["endedAt"] = _timestamp()
    validate_snapshot(snapshot)
    return snapshot
