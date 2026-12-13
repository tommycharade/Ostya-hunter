"""Targeted, read-only monitor adapter. Caller supplies the verified account session."""

import json
import re

from botocore.exceptions import ClientError

from .global_checks import CHECKS, assess, observe
from .scoped import KEY_CHANGES, inline_outcome

FLAGS = {
    "BlockPublicAcls",
    "IgnorePublicAcls",
    "BlockPublicPolicy",
    "RestrictPublicBuckets",
}


def result(passed):
    if not isinstance(passed, bool):
        raise ValueError("incomplete")
    return "PASS" if passed else "FAIL"


def only(rows):
    if len(rows) != 1:
        raise ValueError("scope")
    return rows[0]


def blocks(load, **params):
    try:
        data = load(**params)["PublicAccessBlockConfiguration"]
    except ClientError as e:
        if e.response["Error"]["Code"] != "NoSuchPublicAccessBlockConfiguration":
            raise
        return dict.fromkeys(FLAGS, False)
    if not all(type(data.get(k)) is bool for k in FLAGS):
        raise ValueError("incomplete")
    return data


def bucket_block(bucket, account):
    # This control checks a pair at one level. Mixing levels or claiming
    # four-flag compliance would disagree with the corresponding SDK check.
    return any(
        config["IgnorePublicAcls"] and config["RestrictPublicBuckets"]
        for config in (bucket, account)
    )


def bucket(client, parent, account, target, region, check):
    if not re.fullmatch("[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]", target):
        raise ValueError("bucket")
    args = {"Bucket": target, "ExpectedBucketOwner": account}
    where = client.get_bucket_location(**args)["LocationConstraint"] or "us-east-1"
    if ("eu-west-1" if where == "EU" else where) != region:
        raise ValueError("region")
    flags = blocks(client.get_public_access_block, **args)
    inherited = blocks(parent.get_public_access_block, AccountId=account)
    protected = bucket_block(flags, inherited)
    if check == "s3_bucket_level_public_access_block":
        return result(protected)
    if protected:
        return "PASS"
    from prowler.providers.aws.services.iam.lib.policy import is_policy_public

    grants = client.get_bucket_acl(**args)["Grants"]
    if any(
        g["Grantee"]["Type"] == "Group"
        and g["Grantee"]["URI"].endswith(("/AllUsers", "/AuthenticatedUsers"))
        for g in grants
    ):
        return "FAIL"
    try:
        doc = json.loads(client.get_bucket_policy(**args)["Policy"])
    except ClientError as exc:
        if exc.response["Error"]["Code"] == "NoSuchBucketPolicy":
            return "PASS"
        raise
    return result(not is_policy_public(doc, account))


def ebs_default(data):
    return result(data["EbsEncryptionByDefault"])


def read(session, c, event, spec, target, prior=None):
    op = event.operation
    region = event.region
    account = c.account

    def client(kind):
        return session.client(kind, region_name=region)

    check = spec["check"]
    evidence = {}
    if op in CHECKS:
        evidence = observe(session, account, op, target, prior)
        state = assess(op, account, target, evidence)
    elif op in KEY_CHANGES:
        evidence = client("kms").describe_key(KeyId=target)["KeyMetadata"]
        state = result(evidence["Enabled"])
    elif op == "UpdateWebACL":
        _, name, uid = target.rsplit("/", 2)
        evidence = client("wafv2").get_web_acl(Scope="CLOUDFRONT", Name=name, Id=uid)[
            "WebACL"
        ]
        state = result(bool(evidence["Rules"]))
    elif op == "PutRolePolicy":
        role, policy = target.split("/")[2::2]
        evidence = {
            **client("iam").get_role_policy(RoleName=role, PolicyName=policy),
            "Account": account,
        }
        state = inline_outcome(evidence["PolicyDocument"])
    elif spec["service"] == "s3":
        state = bucket(
            client("s3"), client("s3control"), account, target, region, check
        )
    elif spec["service"] == "s3-account":
        flags = blocks(client("s3control").get_public_access_block, AccountId=account)
        state = result(flags["IgnorePublicAcls"] and flags["RestrictPublicBuckets"])
    elif check == "ec2_ebs_default_encryption":
        state = ebs_default(client("ec2").get_ebs_encryption_by_default())
    elif op == "RunInstances":
        reservation = only(
            client("ec2").describe_instances(InstanceIds=[target])["Reservations"]
        )
        obj = only(reservation["Instances"])
        if obj["InstanceId"] != target or reservation["OwnerId"] != account:
            raise ValueError("scope")
        state = result(not obj.get("PublicIpAddress"))
    elif op == "CreateVolume":
        obj = only(client("ec2").describe_volumes(VolumeIds=[target])["Volumes"])
        if obj["VolumeId"] != target:
            raise ValueError("scope")
        state = result(obj["Encrypted"])
    elif spec["service"] == "rds":
        obj = only(
            client("rds").describe_db_instances(DBInstanceIdentifier=target)[
                "DBInstances"
            ]
        )
        if obj["DBInstanceIdentifier"] != target:
            raise ValueError("scope")
        state = (
            result(not obj["PubliclyAccessible"])
            if type(obj["PubliclyAccessible"]) is bool
            else "UNKNOWN"
        )
    elif spec["service"] == "iam" and op.endswith("AccessKey"):
        page = client("iam").list_access_keys(UserName=target)
        if page["IsTruncated"]:
            raise ValueError("incomplete")
        state = result(
            sum(v["Status"] == "Active" for v in page["AccessKeyMetadata"]) < 2
        )
    elif spec["service"] == "iam":
        entity = op.removeprefix("Attach").removeprefix("Detach").removesuffix("Policy")
        methods = {
            "Role": "list_attached_role_policies",
            "User": "list_attached_user_policies",
            "Group": "list_attached_group_policies",
        }
        page = getattr(client("iam"), methods[entity])(**{entity + "Name": target})
        if page["IsTruncated"]:
            raise ValueError("incomplete")
        state = result(
            not any(
                p["PolicyArn"] == "arn:aws:iam::aws:policy/AdministratorAccess"
                for p in page["AttachedPolicies"]
            )
        )
    elif spec["service"] == "kms":
        obj = client("kms").describe_key(KeyId=target)["KeyMetadata"]
        if obj["AWSAccountId"] != account or target not in (obj["Arn"], obj["KeyId"]):
            raise ValueError("scope")
        state = result(
            obj["KeyState"] not in ("PendingDeletion", "PendingReplicaDeletion")
        )
    elif spec["service"] == "cloudfront":
        obj = client("cloudfront").get_distribution_config(Id=target)[
            "DistributionConfig"
        ]
        state = result(obj["Logging"]["Enabled"])
    elif spec["service"] == "cloudtrail":
        ct = client("cloudtrail")
        obj = ct.get_trail(Name=target)["Trail"]
        if obj["HomeRegion"] != region or not obj["TrailARN"].startswith(
            f"arn:aws:cloudtrail:{region}:{account}:"
        ):
            raise ValueError("scope")
        selectors = ct.get_event_selectors(TrailName=obj["TrailARN"])
        if "EventSelectors" not in selectors:
            raise ValueError("advanced_selectors")
        state = result(
            obj["IsMultiRegionTrail"]
            and ct.get_trail_status(Name=obj["TrailARN"])["IsLogging"]
            and any(
                s["IncludeManagementEvents"] and s["ReadWriteType"] == "All"
                for s in selectors["EventSelectors"]
            )
        )
    elif spec["service"] == "config":
        obj = only(
            client("config").describe_configuration_recorder_status(
                ConfigurationRecorderNames=[target]
            )["ConfigurationRecordersStatus"]
        )
        if obj["name"] != target:
            raise ValueError("scope")
        # A single region cannot establish a cross-region PASS.
        state = "UNKNOWN" if obj["recording"] else "FAIL"
    elif check == "vpc_flow_logs_enabled":
        if op == "DeleteFlowLogs":
            if not prior or prior.get("flow") != target:
                raise ValueError("prior_required")
            target = prior["vpc"]
        if not target.startswith("vpc-"):
            raise ValueError("parent_required")
        page = client("ec2").describe_flow_logs(
            Filter=[{"Name": "resource-id", "Values": [target]}]
        )
        if page.get("NextToken"):
            raise ValueError("incomplete")
        state = result(
            any(
                log["ResourceId"] == target and log["FlowLogStatus"] == "ACTIVE"
                for log in page["FlowLogs"]
            )
        )
    elif check.startswith("ec2_securitygroup"):
        group = only(
            client("ec2").describe_security_groups(GroupIds=[target])["SecurityGroups"]
        )
        if group["GroupId"] != target or group["OwnerId"] != account:
            raise ValueError("scope")
        from prowler.providers.aws.services.ec2.lib.security_groups import (
            check_security_group,
        )

        permissions = group["IpPermissions"]
        # Prefix lists need independent membership evidence. Never infer a
        # pass from the absence of inline CIDRs in such a rule.
        if any(p.get("PrefixListIds") for p in permissions):
            return "UNKNOWN", {}
        if not any(
            check_security_group(p, "-1", any_address=True, all_ports=True)
            for p in permissions
        ):
            return "PASS", {}
        page = client("ec2").describe_network_interfaces(
            Filters=[{"Name": "group-id", "Values": [target]}], MaxResults=100
        )
        if page.get("NextToken"):
            return "UNKNOWN", {}
        enis = page["NetworkInterfaces"]
        if not enis or any(
            target not in [g["GroupId"] for g in nic["Groups"]] for nic in enis
        ):
            return "UNKNOWN", {}
        state = result(
            all(
                nic["InterfaceType"] in ("api_gateway_managed", "vpc_endpoint")
                or nic.get("Attachment", {}).get("InstanceOwnerId") == "amazon-elb"
                for nic in enis
            )
        )
    else:
        state = "UNSUPPORTED"
    return state, evidence
