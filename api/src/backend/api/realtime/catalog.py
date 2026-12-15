"""Monitor-only event contract. A match is an input to a check, never a result."""

import hashlib
import json
import re
from datetime import datetime
from uuid import UUID

from .global_checks import CHECKS, resolve
from .scoped import SCOPED_CHANGES, activity_success, target_for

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
    "ostya_kms_customer_key_enabled",
    reason="Verify the exact customer key using its DescribeKey state and enabled flag.",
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
    "cloudfront",
    "UpdateDistribution",
    "requestParameters.id",
    "cloudfront_distributions_logging_enabled",
)
add(
    "waf-global",
    "UpdateWebACL",
    "requestParameters.id",
    "wafv2_webacl_with_rules",
    source="wafv2",
    reason="Match the CloudFront web ACL name, ID and global ARN to its rules.",
)
add(
    "iam",
    "PutRolePolicy",
    "requestParameters.roleName",
    "iam_inline_policy_no_administrative_privileges",
    reason="Resolve the role and policy together and evaluate the current inline document.",
)
add(
    "sts",
    "GetFederationToken",
    "",
    decision="activity",
    reason="Federation grants a session and has no resource-state verdict.",
)
for operation, control in CHECKS.items():
    service = (
        "organizations"
        if operation in ("AttachPolicy", "DetachPolicy", "UpdatePolicy")
        else "route53"
        if operation == "ChangeResourceRecordSets"
        else "iam"
    )
    add(
        service,
        operation,
        "scoped",
        control,
        reason="Require account-bound independent evidence for every affected target.",
    )
    OPERATIONS[operation]["version"] = "3"

for operation in (*SCOPED_CHANGES, "ConsoleLogin", "AssumeRole", "GetFederationToken"):
    OPERATIONS[operation]["version"] = "2"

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
    if not isinstance(raw, dict):
        raise ValueError("schema")
    if raw.get("recipientAccountId") != account:
        raise ValueError("detail_account")
    if raw.get("awsRegion") != region:
        raise ValueError("detail_region")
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
    elif decision == "activity":
        if name == "AssumeRole" and external_session(raw, account):
            decision = "external"
        elif not activity_success(name, account, response or {}):
            decision = "rescan"
    elif decision == "check":
        if name in CHECKS:
            try:
                targets = resolve(
                    name, account, raw.get("requestParameters"), response or {}, raw
                )
            except (ValueError, AttributeError, TypeError, KeyError):
                targets = []
        elif name in SCOPED_CHANGES:
            target = target_for(
                name, account, region, raw.get("requestParameters"), response or {}
            )
            targets = [target] if target else []
        elif spec["path"] == "account":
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


def external_session(raw, account):
    issuer = raw.get("userIdentity") or {}
    request = raw.get("requestParameters") or {}
    user = (raw.get("responseElements") or {}).get("assumedRoleUser") or {}
    if (
        not all(isinstance(row, dict) for row in (issuer, request, user))
        or issuer.get("accountId") != account
    ):
        return False
    match = re.fullmatch(
        r"arn:aws:iam::(\d{12}):role/(?:[^/]+/)*([^/]+)",
        str(request.get("roleArn", "")),
    )
    return bool(
        match
        and match[1] != account
        and re.fullmatch(
            f"arn:aws:sts::{match[1]}:assumed-role/{re.escape(match[2])}/[^/]+",
            str(user.get("arn", "")),
        )
    )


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
    # A global endpoint can deliver through Virginia for another serving
    # region. Preserve transport evidence separately, never grant queue credit.
    actual = detail.get("awsRegion")
    extra = detail.get("additionalEventData")
    metadata = extra.get("RequestDetails") if isinstance(extra, dict) else None
    if (
        region == "us-east-1"
        and actual != region
        and detail.get("eventName") == "AssumeRole"
        and isinstance(metadata, dict)
        and metadata.get("endpointType") == "global"
        and isinstance(serving := metadata.get("awsServingRegion"), str)
        and re.fullmatch(r"[a-z]{2}(?:-[a-z]+)+-[0-9]+", serving)
        and (
            actual == serving
            or (
                actual == "global"
                and (detail.get("tlsDetails") or {}).get("clientProvidedHostHeader")
                == "sts.amazonaws.com"
            )
        )
    ):
        # EventBridge can carry a literal 'global' in the detail. Only the
        # attributed serving region may be used for transit validation.
        event = classify({**detail, "awsRegion": serving}, account, serving, now)
        if event["decision"] in ("activity", "external"):
            return {**event, "decision": "transit"}
        raise ValueError("detail_region")
    return classify(detail, account, region, now)
