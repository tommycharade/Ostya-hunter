"""Read-only, region-scoped reconciliation. No alert dispatch or queue credit."""

import json
import time
from datetime import UTC, datetime
from types import SimpleNamespace

import boto3
from api.db_utils import rls_transaction
from api.models import ProviderSecret, RealtimeConnection
from api.scan_trust import verified_role
from botocore.config import Config

from . import catalog, global_checks, reader, service
from .coverage import DAY, HEARTBEAT
from .scoped import inline_outcome

CONFIG = Config(
    connect_timeout=4,
    read_timeout=15,
    retries={"total_max_attempts": 4, "mode": "standard"},
)
# Constrain the temporary session independently of the delegated scan policy.
READS = """
ec2:DescribeRegions ec2:GetEbsEncryptionByDefault ec2:DescribeVolumes ec2:DescribeInstances
ec2:DescribeSecurityGroups ec2:DescribeNetworkInterfaces ec2:DescribeFlowLogs ec2:DescribeVpcs
rds:DescribeDBInstances kms:ListKeys kms:DescribeKey config:DescribeConfigurationRecorderStatus
cloudtrail:DescribeTrails cloudtrail:GetTrailStatus cloudtrail:GetEventSelectors cloudtrail:LookupEvents
s3:ListAllMyBuckets s3:GetBucketLocation s3:GetBucketPublicAccessBlock
s3:GetAccountPublicAccessBlock s3:GetBucketAcl s3:GetBucketPolicy
iam:GetAccountAuthorizationDetails iam:ListAccessKeys iam:GetRole iam:GetRolePolicy iam:ListRoles
iam:ListRolePolicies cloudfront:ListDistributions cloudfront:GetDistributionConfig wafv2:ListWebACLs wafv2:GetWebACL
organizations:DescribePolicy organizations:ListTargetsForPolicy
route53:GetChange route53:ListResourceRecordSets route53:GetHostedZone
""".split()


def scan_session(provider, credentials):
    bound = verified_role(provider, credentials)
    role = bound["role_arn"]
    sts = boto3.client("sts", region_name="us-east-1", config=CONFIG)
    name = "HunterRegionalRescan"
    assumed = sts.assume_role(
        RoleArn=role,
        RoleSessionName=name,
        ExternalId=bound["external_id"],
        DurationSeconds=900,
        Policy=json.dumps(
            {
                "Version": "2012-10-17",
                "Statement": [{"Effect": "Allow", "Action": READS, "Resource": "*"}],
            },
            separators=(",", ":"),
        ),
    )
    token = assumed["Credentials"]
    session = boto3.Session(
        aws_access_key_id=token["AccessKeyId"],
        aws_secret_access_key=token["SecretAccessKey"],
        aws_session_token=token["SessionToken"],
        region_name="us-east-1",
    )
    identity = session.client("sts", config=CONFIG).get_caller_identity()
    expected = (
        f"arn:aws:sts::{provider.uid}:assumed-role/{role.rsplit('/', 1)[-1]}/{name}"
    )
    if (
        identity["Account"] != provider.uid
        or identity["Arn"] != expected
        or identity["UserId"] != assumed["AssumedRoleUser"]["AssumedRoleId"]
    ):
        raise ValueError("scan_identity")
    return session


def pages(method, key, *, token="NextToken", param=None, **kwargs):
    """Never count partial, repeated or malformed inventories as complete."""
    seen = set()
    for _ in range(10000):
        page = method(**kwargs)
        if not isinstance(page.get(key), list):
            raise ValueError("incomplete_inventory")
        yield from page[key]
        more = page.get(token)
        if not more:
            if (
                page.get("IsTruncated")
                or page.get("NextToken")
                or page.get("NextMarker")
            ):
                raise ValueError("truncated_inventory")
            return
        if not isinstance(more, str) or more in seen:
            raise ValueError("repeated_token")
        seen.add(more)
        kwargs[param or token] = more
    raise ValueError("inventory_limit")


def evidence(c, region, epoch, started, checked, controls):
    required = {
        catalog.OPERATIONS[n]["check"]: catalog.OPERATIONS[n]["version"]
        for n in catalog.expected(region)
        if catalog.OPERATIONS[n]["decision"] == "check"
    }
    if controls.keys() != required.keys():
        raise ValueError("incomplete_controls")
    rows = []
    for check, version in sorted(required.items()):
        results = controls[check]
        if not isinstance(results, list) or set(results) - {"PASS", "FAIL"}:
            raise ValueError("incomplete_scope")
        rows.append(
            {
                "epoch": epoch,
                "account": c.account,
                "region": region,
                "scope": "region",
                "complete": True,
                "started": started,
                "checked": checked,
                "check": check,
                "version": version,
                "targets": len(results),
                "failures": results.count("FAIL"),
                "outcome": (
                    "FAIL" if "FAIL" in results else "PASS" if results else "EMPTY"
                ),
            }
        )
    return rows


def regional(session, c, region):
    def client(name):
        return session.client(name, region_name=region, config=CONFIG)

    account = c.account
    ec2 = client("ec2")
    controls = {
        "ec2_ebs_default_encryption": [
            reader.ebs_default(ec2.get_ebs_encryption_by_default())
        ]
    }
    controls["ec2_ebs_volume_encryption"] = [
        reader.result(v["Encrypted"]) for v in pages(ec2.describe_volumes, "Volumes")
    ]
    ips = []
    for reservation in pages(ec2.describe_instances, "Reservations"):
        if reservation["OwnerId"] != account:
            raise ValueError("wrong_owner")
        ips.extend(
            reader.result(not inst.get("PublicIpAddress"))
            for inst in reservation["Instances"]
        )
    controls["ec2_instance_public_ip"] = ips
    name = "AuthorizeSecurityGroupIngress"
    controls[catalog.OPERATIONS[name]["check"]] = [
        reader.read(
            session,
            c,
            SimpleNamespace(region=region, operation=name),
            catalog.OPERATIONS[name],
            group["GroupId"],
        )[0]
        for group in pages(ec2.describe_security_groups, "SecurityGroups")
    ]
    flows = {
        log["ResourceId"]
        for log in pages(ec2.describe_flow_logs, "FlowLogs")
        if log["FlowLogStatus"] == "ACTIVE"
    }
    controls["vpc_flow_logs_enabled"] = [
        reader.result(v["VpcId"] in flows) for v in pages(ec2.describe_vpcs, "Vpcs")
    ]
    controls["rds_instance_no_public_access"] = [
        reader.result(not db["PubliclyAccessible"])
        for db in pages(
            client("rds").describe_db_instances, "DBInstances", token="Marker"
        )
    ]
    kms = client("kms")
    deletion = []
    enabled = []
    for key in pages(kms.list_keys, "Keys", token="NextMarker", param="Marker"):
        meta = kms.describe_key(KeyId=key["KeyId"])["KeyMetadata"]
        if meta["AWSAccountId"] != account or meta["KeyId"] != key["KeyId"]:
            raise ValueError("key_scope")
        if meta["KeyManager"] == "CUSTOMER":
            deletion.append(
                reader.result(
                    meta["KeyState"]
                    not in ("PendingDeletion", "PendingReplicaDeletion")
                )
            )
            enabled.append(reader.result(meta["Enabled"]))
    controls["kms_cmk_not_deleted_unintentionally"] = deletion
    controls["ostya_kms_customer_key_enabled"] = enabled
    # A pass for Config needs evidence from every enabled region.
    recording = []
    for location in c.inventory["regions"]:
        cfg = session.client("config", region_name=location, config=CONFIG)
        recorders = cfg.describe_configuration_recorder_status()[
            "ConfigurationRecordersStatus"
        ]
        recording.append(any(r["recording"] for r in recorders))
    controls["config_recorder_all_regions_enabled"] = [reader.result(all(recording))]
    trails = client("cloudtrail").describe_trails(includeShadowTrails=True)["trailList"]
    logging = []
    for trail in trails:
        arn = trail["TrailARN"]
        home = trail["HomeRegion"]
        if not arn.startswith(f"arn:aws:cloudtrail:{home}:{account}:trail/"):
            raise ValueError("unverified_trail_owner")
        if not trail["IsMultiRegionTrail"]:
            continue
        ct = session.client("cloudtrail", region_name=home, config=CONFIG)
        running = ct.get_trail_status(Name=arn)["IsLogging"]
        selectors = ct.get_event_selectors(TrailName=arn)["EventSelectors"]
        logging.append(
            running
            and any(
                s["ReadWriteType"] == "All"
                and s["IncludeManagementEvents"]
                and not s.get("ExcludeManagementEventSources")
                for s in selectors
            )
        )
    controls["cloudtrail_multi_region_enabled_logging_management_events"] = [
        reader.result(any(logging))
    ]
    s3 = client("s3")
    parent = client("s3control")
    flags = reader.blocks(parent.get_public_access_block, AccountId=account)
    controls["s3_account_level_public_access_blocks"] = [
        reader.result(flags["IgnorePublicAcls"] and flags["RestrictPublicBuckets"])
    ]
    names = [
        item["Name"]
        for item in pages(
            s3.list_buckets,
            "Buckets",
            token="ContinuationToken",
            BucketRegion=region,
            MaxBuckets=1000,
        )
    ]
    for check in ("s3_bucket_level_public_access_block", "s3_bucket_public_access"):
        controls[check] = [
            reader.bucket(s3, parent, account, name, region, check) for name in names
        ]
    return controls


def iam_inventory(session, account):
    client = session.client("iam", config=CONFIG)
    entities = {"Role": [], "Group": [], "User": [], "Policies": []}
    args = {"Filter": ["User", "Role", "Group", "LocalManagedPolicy"]}
    seen = set()
    while True:
        page = client.get_account_authorization_details(**args)
        for kind, items in entities.items():
            name = kind + "DetailList" if kind != "Policies" else kind
            batch = page[name]
            if not isinstance(batch, list) or not all(
                x["Arn"].startswith(f"arn:aws:iam::{account}:") for x in batch
            ):
                raise ValueError("invalid_iam_inventory")
            items.extend(batch)
        if not page["IsTruncated"]:
            break
        marker = page["Marker"]
        if not marker or marker in seen:
            raise ValueError("iam_pagination")
        seen.add(marker)
        args["Marker"] = marker

    trust = []
    inline = []
    for role in entities["Role"]:
        name = role["RoleName"]
        rid = role["RoleId"]
        trust.append(
            global_checks.assess(
                "CreateRole",
                account,
                name + "/" + rid,
                {
                    "account": account,
                    "role": name,
                    "id": rid,
                    "target": name + "/" + rid,
                    "trust": role["AssumeRolePolicyDocument"],
                },
            )
        )
        inline.extend(
            inline_outcome(p["PolicyDocument"]) for p in role["RolePolicyList"]
        )
    managed = []
    for policy in entities["Policies"]:
        version = reader.only(
            [
                p
                for p in policy["PolicyVersionList"]
                if p["VersionId"] == policy["DefaultVersionId"]
            ]
        )
        managed.append(inline_outcome(version["Document"]))
    keys = []
    for user in entities["User"]:
        metadata = pages(
            client.list_access_keys,
            "AccessKeyMetadata",
            UserName=user["UserName"],
            token="Marker",
        )
        keys.append(
            reader.result(sum(key["Status"] == "Active" for key in metadata) < 2)
        )
    results = {
        "ostya_iam_role_trust_bound": trust,
        "iam_inline_policy_no_administrative_privileges": inline,
        "iam_policy_no_administrative_privileges": managed,
        "iam_user_two_active_access_key": keys,
    }
    for kind in ("Role", "User", "Group"):
        name = catalog.OPERATIONS["Attach" + kind + "Policy"]["check"]
        results[name] = [
            reader.result(
                not any(
                    policy["PolicyArn"] == "arn:aws:iam::aws:policy/AdministratorAccess"
                    for policy in item["AttachedManagedPolicies"]
                )
            )
            for item in entities[kind]
        ]
    return results


def global_inventory(session, account):
    controls = iam_inventory(session, account)
    cf = session.client("cloudfront", config=CONFIG)

    def distributions(**params):
        data = cf.list_distributions(**params)["DistributionList"]
        if data["Quantity"] == 0:
            data.setdefault("Items", [])
        return data

    controls["cloudfront_distributions_logging_enabled"] = [
        reader.result(
            cf.get_distribution_config(Id=d["Id"])["DistributionConfig"]["Logging"][
                "Enabled"
            ]
        )
        for d in pages(distributions, "Items", token="NextMarker", param="Marker")
    ]
    waf = session.client("wafv2", region_name="us-east-1", config=CONFIG)
    rules = []
    for summary in pages(
        waf.list_web_acls, "WebACLs", token="NextMarker", Scope="CLOUDFRONT"
    ):
        acl = waf.get_web_acl(
            Scope="CLOUDFRONT", Name=summary["Name"], Id=summary["Id"]
        )["WebACL"]
        if acl["Id"] != summary["Id"] or not acl["ARN"].startswith(
            f"arn:aws:wafv2:us-east-1:{account}:global/"
        ):
            raise ValueError("webacl_scope")
        rules.append(reader.result(bool(acl["Rules"])))
    controls["wafv2_webacl_with_rules"] = rules
    return controls


# These controls describe transitions, not a static property of every resource.
TRANSITIONS = (
    "DeleteRole",
    "DeleteRolePolicy",
    "UpdatePolicy",
    "AttachPolicy",
    "DetachPolicy",
    "ChangeResourceRecordSets",
)


def transitions(session, c, region, start, end):
    if start < end - 90 * DAY + 60 or end < start:
        raise ValueError("history_unavailable")
    trail = session.client("cloudtrail", region_name=region, config=CONFIG)
    results = {}
    for op in TRANSITIONS:
        results.setdefault(catalog.OPERATIONS[op]["check"], [])

        def lookup(**params):
            return service.limited_lookup(
                c.account, region, lambda: trail.lookup_events(**params)
            )

        records = pages(
            lookup,
            "Events",
            LookupAttributes=[{"AttributeKey": "EventName", "AttributeValue": op}],
            StartTime=datetime.fromtimestamp(start, UTC),
            EndTime=datetime.fromtimestamp(end, UTC),
            MaxResults=50,
        )
        for record in records:
            raw = json.loads(record["CloudTrailEvent"])
            event = catalog.classify(raw, c.account, region, end)
            if (
                event["id"] != record["EventId"]
                or event["operation"] != op
                or record["EventName"] != op
                or not start <= event["occurred"] <= end
            ):
                raise ValueError("history_mismatch")
            if event["decision"] == "denied":
                continue
            if event["decision"] != "check" or not event["targets"]:
                raise ValueError("unknown_transition")
            for target in event["targets"]:
                # Never infer successful deletion from absence alone.
                proof = global_checks.observe(session, c.account, op, target)
                results[catalog.OPERATIONS[op]["check"]].append(
                    global_checks.assess(op, c.account, target, proof)
                )
    return results


def history_start(session, c, region, interval, now):
    # Capture backlogged events as well as the observed gap. The deployed feed
    # retains messages for four days, plus EventBridge's one-day retry window.
    start = interval[0] - 5 * DAY
    if start < now - 90 * DAY + 60:
        raise ValueError("history_unavailable")
    name = f"ostya-{c.binding}-events"
    trail = session.client("cloudtrail", region_name=region, config=CONFIG)

    def lookup(**params):
        return service.limited_lookup(
            c.account, region, lambda: trail.lookup_events(**params)
        )

    created = []
    for item in pages(
        lookup,
        "Events",
        LookupAttributes=[
            {"AttributeKey": "EventName", "AttributeValue": "CreateQueue"}
        ],
        StartTime=datetime.fromtimestamp(start, UTC),
        EndTime=datetime.fromtimestamp(interval[0], UTC),
        MaxResults=50,
    ):
        raw = json.loads(item["CloudTrailEvent"])
        if (raw.get("requestParameters") or {}).get("queueName") != name or raw.get(
            "errorCode"
        ):
            continue
        if (
            raw["eventSource"] != "sqs.amazonaws.com"
            or raw["eventName"] != "CreateQueue"
            or raw["eventID"] != item["EventId"]
            or raw["awsRegion"] != region
            or raw["recipientAccountId"] != c.account
        ):
            raise ValueError("queue_origin")
        timestamp = int(item["EventTime"].timestamp())
        if start <= timestamp <= min(int(c.inserted_at.timestamp()), interval[0]):
            created.append(timestamp)
    # Never truncate the lookback without an independently attributed creation.
    return min(created) if created else start


def inspect_scope(c, region, interval, started, session):
    from .collector import read_inventory
    from .coverage import discovery

    identity = session.client("sts", config=CONFIG).get_caller_identity()
    inventory = read_inventory(session.client("ec2", config=CONFIG))
    verified = discovery(
        c.inventory, c.account, c.partition, identity, inventory, started
    )
    if verified["revision"] != c.inventory["revision"]:
        raise ValueError("inventory_changed")
    controls = regional(session, c, region)
    if region == "us-east-1":
        controls.update(global_inventory(session, c.account))
        start = history_start(session, c, region, interval, started)
        controls.update(transitions(session, c, region, start, started))
    return evidence(
        c, region, service.generation(c), started, int(time.time()), controls
    )


def run(tenant, binding, region, *, resolve=False):
    """A local operator may request a scan but may never supply the evidence."""
    tenant = str(tenant)
    with rls_transaction(tenant):
        c = RealtimeConnection.objects.get(tenant_id=tenant, binding=binding)
        started = int(time.time())
        c = service.active(c, region, started)
        feed = c.feeds.get(region, {})
        interval = feed.get("gap")
        if (
            c.policy.get("entitled") is not True
            or c.policy.get("mode", "monitor") not in ("monitor", "observe")
            or not interval
            or feed.get("epoch") != service.generation(c)
            or not feed.get("healthy")
            or feed.get("recovering")
            or not 0 <= started - feed.get("observed", 0) < HEARTBEAT
            or feed["observed"] < interval[1]
            or started - interval[1] < 120
        ):
            raise ValueError("scope_not_ready")
        secret = ProviderSecret.objects.get(
            tenant_id=tenant, provider_id=c.provider_id, secret_type="role"
        )
        provider = c.provider
        credentials = secret.secret
    session = scan_session(provider, credentials)
    rows = inspect_scope(c, region, interval, started, session)
    result = {
        "region": region,
        "interval": interval,
        "observations": rows,
        "resolved": False,
    }
    if resolve:
        with rls_transaction(tenant):
            c = service.active(c, region, int(time.time()))
            ProviderSecret.objects.select_for_update().get(
                tenant_id=tenant,
                provider_id=c.provider_id,
                pk=secret.pk,
                updated_at=secret.updated_at,
            )
            now = int(time.time())
            if not 0 <= now - c.feeds[region].get("observed", 0) < HEARTBEAT:
                raise ValueError("stale_inspection")
            result["summary"] = service.resolve_gap(c, region, interval, now, rows)
            result["resolved"] = True
    return result
