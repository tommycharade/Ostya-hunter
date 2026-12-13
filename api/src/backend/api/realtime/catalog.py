"""Monitor-only event contract. A match is an input to a check, never a result."""

import hashlib
import json
import re
from datetime import datetime
from uuid import UUID

# Empty locations mean any enabled region, not the two scan preferences.
GLOBAL = {
    "iam": ["us-east-1"],
    "s3-account": [],
    "signin": [],
    "sts": [],
    "organizations": ["us-east-1"],
    "cloudfront": ["us-east-1"],
    "route53": ["us-east-1"],
    "waf-global": ["us-east-1"],
}
OPERATIONS = {}
OWNER = "Cloud platform"
# A reviewed register expires independently of transport proofs.
REVIEW_UNTIL = "2027-06-30"


def add(service, names, path, check="", *, source=None, reason="", decision="check"):
    for name in names.split():
        assert name not in OPERATIONS
        OPERATIONS[name] = {
            "service": service,
            "source": (source or service) + ".amazonaws.com",
            "path": path,
            "check": check,
            "decision": decision,
            "owner": OWNER,
            "expires": REVIEW_UNTIL,
            "reason": reason
            or "Re-evaluate the affected resource after the recorded change.",
            "version": "1",
        }


add(
    "ec2",
    "AuthorizeSecurityGroupIngress RevokeSecurityGroupIngress ModifySecurityGroupRules",
    "requestParameters.groupId",
    "ec2_securitygroup_allow_ingress_from_internet_to_any_port",
)
add(
    "s3",
    "PutBucketPublicAccessBlock DeleteBucketPublicAccessBlock",
    "requestParameters.bucketName",
    "s3_bucket_level_public_access_block",
)
add(
    "s3-account",
    "PutAccountPublicAccessBlock DeletePublicAccessBlock PutPublicAccessBlock DeleteAccountPublicAccessBlock",
    "account",
    "s3_account_level_public_access_blocks",
    source="s3",
)
add(
    "s3",
    "PutBucketPolicy DeleteBucketPolicy",
    "requestParameters.bucketName",
    "s3_bucket_public_access",
)
add(
    "cloudtrail",
    "StopLogging DeleteTrail UpdateTrail StartLogging CreateTrail",
    "requestParameters.name",
    "cloudtrail_multi_region_enabled_logging_management_events",
)
add(
    "config",
    "StopConfigurationRecorder DeleteConfigurationRecorder StartConfigurationRecorder PutConfigurationRecorder",
    "requestParameters.configurationRecorderName|requestParameters.configurationRecorder.name",
    "config_recorder_all_regions_enabled",
)
add(
    "ec2",
    "DeleteFlowLogs",
    "requestParameters.flowLogIdSet.items.*.flowLogId",
    "vpc_flow_logs_enabled",
    reason="Resolve the former network resource from inventory before a scoped check.",
)
add(
    "ec2",
    "CreateFlowLogs",
    "requestParameters.resourceIdSet.items.*.resourceId",
    "vpc_flow_logs_enabled",
)
add(
    "kms",
    "ScheduleKeyDeletion CancelKeyDeletion",
    "requestParameters.keyId",
    "kms_cmk_not_deleted_unintentionally",
)
add(
    "kms",
    "DisableKey EnableKey",
    "requestParameters.keyId",
    decision="unsupported",
    reason="Key state requires a dedicated enabled-state check. Rotation is insufficient.",
)
add(
    "ec2",
    "DisableEbsEncryptionByDefault EnableEbsEncryptionByDefault",
    "account",
    "ec2_ebs_default_encryption",
)
add("ec2", "CreateVolume", "responseElements.volumeId", "ec2_ebs_volume_encryption")
add(
    "ec2",
    "RunInstances",
    "responseElements.instancesSet.items.*.instanceId",
    "ec2_instance_public_ip",
)
add(
    "rds",
    "CreateDBInstance ModifyDBInstance",
    "requestParameters.dBInstanceIdentifier|requestParameters.dbInstanceIdentifier",
    "rds_instance_no_public_access",
)
for kind, check in [
    ("User", "iam_user_administrator_access_policy"),
    ("Role", "iam_role_administratoraccess_policy"),
    ("Group", "iam_group_administrator_access_policy"),
]:
    add(
        "iam",
        f"Attach{kind}Policy Detach{kind}Policy",
        "requestParameters." + kind.lower() + "Name",
        check,
    )
add(
    "iam",
    "CreateAccessKey DeleteAccessKey UpdateAccessKey",
    "requestParameters.userName|responseElements.accessKey.userName|userIdentity.userName",
    "iam_user_two_active_access_key",
)
add(
    "signin",
    "ConsoleLogin",
    "",
    decision="activity",
    reason="Sign-in is an activity, not a resource configuration check.",
)
add(
    "sts",
    "AssumeRole",
    "",
    decision="activity",
    reason="Role sessions have no resource-state verdict.",
)
add(
    "organizations",
    "UpdatePolicy AttachPolicy DetachPolicy",
    "requestParameters.policyId",
    decision="unsupported",
    reason="Organisation policies need a scoped policy resolver.",
)
add(
    "cloudfront",
    "UpdateDistribution",
    "requestParameters.id",
    "cloudfront_distributions_logging_enabled",
)
add(
    "route53",
    "ChangeResourceRecordSets",
    "requestParameters.hostedZoneId",
    decision="unsupported",
    reason="DNS record changes need a record-specific check.",
)
add(
    "waf-global",
    "UpdateWebACL",
    "requestParameters.id",
    source="wafv2",
    decision="unsupported",
    reason="Global web ACL changes need scope-aware attribution.",
)
add(
    "iam",
    "CreateRole DeleteRole PutRolePolicy DeleteRolePolicy",
    "requestParameters.roleName",
    decision="unsupported",
    reason="Role lifecycle and inline permissions require a dedicated resolver.",
)
add(
    "sts",
    "GetFederationToken",
    "",
    decision="activity",
    reason="Federation grants a session and has no resource-state verdict.",
)
REVISION = hashlib.sha256(
    json.dumps([OPERATIONS, GLOBAL], sort_keys=True).encode()
).hexdigest()


def expected(region):
    return {
        name
        for name, op in OPERATIONS.items()
        if not GLOBAL.get(op["service"]) or region in GLOBAL[op["service"]]
    }


def values(obj, path):
    if not path:
        return (
            [obj]
            if isinstance(obj, str)
            and re.fullmatch(r"[A-Za-z0-9+=,.@:/_\-]{1,512}", obj)
            else []
        )
    field, *rest = path
    if field == "*":
        if not isinstance(obj, list) or len(obj) > 1000:
            return []
        groups = [values(o, rest) for o in obj]
        return [v for group in groups for v in group] if all(groups) else []
    return values(obj.get(field), rest) if isinstance(obj, dict) else []


def classify(raw, account, region, now):
    if (
        not isinstance(raw, dict)
        or raw.get("recipientAccountId") != account
        or raw.get("awsRegion") != region
    ):
        raise ValueError("account_or_region")
    name = raw.get("eventName")
    if not isinstance(name, str) or name not in expected(region):
        raise ValueError("unclassified")
    spec = OPERATIONS[name]
    if raw.get("eventSource") != spec["source"]:
        raise ValueError("source")
    if (
        spec["service"] == "waf-global"
        and (raw.get("requestParameters") or {}).get("scope") != "CLOUDFRONT"
    ):
        raise ValueError("scope")
    try:
        event = str(UUID(str(raw.get("eventID"))))
        timestamp = datetime.fromisoformat(raw["eventTime"].replace("Z", "+00:00"))
        if (
            timestamp.tzinfo is None
            or timestamp.timestamp() > now + 120
            or timestamp.timestamp() < 0
        ):
            raise ValueError
    except (KeyError, AttributeError, TypeError, ValueError, OverflowError) as exc:
        raise ValueError("schema") from exc
    targets = []
    decision = spec["decision"]
    response = raw.get("responseElements")
    if response is not None and not isinstance(response, dict):
        raise ValueError("response")
    if (
        raw.get("errorCode")
        or raw.get("errorMessage")
        or (
            name == "ConsoleLogin" and (response or {}).get("ConsoleLogin") == "Failure"
        )
    ):
        decision = "denied"
    elif decision == "check":
        if spec["path"] == "account":
            targets = [account]
        else:
            for path in spec["path"].split("|"):
                targets = values(raw, path.split("."))
                if targets:
                    break
        if (
            not targets
            or (response or {}).get("unsuccessful")
            or (response or {}).get("unsuccessfulSet")
            or (response or {}).get("return") is False
        ):
            decision = "rescan"
    return {
        "id": event,
        "region": region,
        "operation": name,
        "targets": sorted(set(targets)),
        "decision": decision,
        "occurred": int(timestamp.timestamp()),
    }


def envelope(body, account, region, now):
    if len(body) > 1048576:
        raise ValueError("size")
    outer = json.loads(body)
    if (
        not isinstance(outer, dict)
        or outer.get("account") != account
        or outer.get("region") != region
        or not isinstance(outer.get("detail"), dict)
    ):
        raise ValueError("envelope")
    detail = outer["detail"]
    kind = (
        "AWS Console Sign In via CloudTrail"
        if detail.get("eventName") == "ConsoleLogin"
        else "AWS API Call via CloudTrail"
    )
    if (
        outer.get("detail-type") != kind
        or outer.get("source")
        != "aws." + str(detail.get("eventSource", "")).split(".")[0]
    ):
        raise ValueError("origin")
    return classify(detail, account, region, now)
