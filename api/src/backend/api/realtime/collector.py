"""Monitor-only AWS adapter. Bindings are supplied by the operator, never by an event."""

import hashlib
import json
import re
import time
from datetime import UTC, datetime
from uuid import UUID

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from . import service
from .contracts import STATE, pattern, policy, trust
from .coverage import HEARTBEAT

CONFIG = Config(connect_timeout=4, read_timeout=15, retries={"total_max_attempts": 1})


def validate_identity(identity, role, account, session):
    name = role["arn"].rsplit("/", 1)[-1]
    if (
        identity.get("Account") != account
        or identity.get("UserId") != role["id"] + ":" + session
        or identity.get("Arn")
        != f"arn:aws:sts::{account}:assumed-role/{name}/{session}"
    ):
        raise ValueError("role_changed")


def assumed(spec, role, region):
    account = spec["account"]
    if not re.fullmatch(
        "arn:aws:iam::" + account + r":role/[A-Za-z0-9+=,.@_/-]+", role["arn"]
    ):
        raise ValueError("invalid_role")
    name = "ostya-" + str(UUID(spec["binding"]))
    response = boto3.client(
        "sts",
        region_name=region,
        config=CONFIG,
        endpoint_url=f"https://sts.{region}.amazonaws.com",
    ).assume_role(
        RoleArn=role["arn"],
        RoleSessionName=name,
        ExternalId=spec["external_id"],
        DurationSeconds=900,
    )
    token = response["Credentials"]
    session = boto3.Session(
        aws_access_key_id=token["AccessKeyId"],
        aws_secret_access_key=token["SecretAccessKey"],
        aws_session_token=token["SessionToken"],
        region_name=region,
    )
    identity = session.client("sts", config=CONFIG).get_caller_identity()
    validate_identity(identity, role, account, name)
    return session, {
        **identity,
        "probe_request": response["ResponseMetadata"]["RequestId"],
    }


def canonical(value):
    """AWS may reorder statements, scalarise single-element arrays and add Sids."""
    if isinstance(value, dict):
        return {
            k: canonical(v) for k, v in sorted(value.items()) if k not in ("Sid", "Id")
        }
    if isinstance(value, list):
        items = sorted([canonical(x) for x in value], key=str)
        return items[0] if len(items) == 1 else items
    return value


def check_feed(account, region, binding, reader, attrs, rule, targets):
    name = f"ostya-{binding}-events"
    source = f"arn:aws:events:{region}:{account}:rule/{name}"
    queue = f"arn:aws:sqs:{region}:{account}:{name}"
    dead = queue[:-6] + "dead"
    redrive = json.loads(attrs["RedrivePolicy"])
    target = targets[0] if len(targets) == 1 else {}
    if (
        rule.get("Arn") != source
        or rule.get("State") != STATE
        or canonical(json.loads(rule["EventPattern"])) != canonical(pattern())
        or target.get("Arn") != queue
        or target.get("DeadLetterConfig", {}).get("Arn") != dead
        or any(k in target for k in ("Input", "InputTransformer", "InputPath"))
        or attrs.get("QueueArn") != queue
        or attrs.get("SqsManagedSseEnabled") != "true"
        or redrive["deadLetterTargetArn"] != dead
        or str(redrive["maxReceiveCount"]) != "5"
        or canonical(json.loads(attrs["Policy"]))
        != canonical(policy(queue, source, account, reader))
    ):
        raise ValueError("feed_mismatch")


def verified_trail(monitor, account, region, cache):
    """Verify logging and selectors on the home trail, including regional shadows."""
    trail_api = monitor.client("cloudtrail", region_name=region, config=CONFIG)
    trails = trail_api.describe_trails(includeShadowTrails=True)["trailList"]
    for trail in trails:
        home = trail.get("HomeRegion")
        arn = trail.get("TrailARN", "")
        if (
            not isinstance(home, str)
            or not re.fullmatch(r"[a-z]{2}(-[a-z]+)+-[0-9]+", home)
            or not arn.startswith(f"arn:aws:cloudtrail:{home}:{account}:trail/")
            or (home != region and trail.get("IsMultiRegionTrail") is not True)
            or trail.get("IncludeGlobalServiceEvents") is not True
        ):
            continue
        if arn not in cache:
            client = monitor.client("cloudtrail", region_name=home, config=CONFIG)
            status = client.get_trail_status(Name=arn)
            selectors = client.get_event_selectors(TrailName=arn)
            cache[arn] = (
                status.get("IsLogging") is True
                and selectors.get("TrailARN") == arn
                and any(
                    s.get("ReadWriteType") == "All"
                    and s.get("IncludeManagementEvents") is True
                    and not s.get("ExcludeManagementEventSources")
                    for s in selectors.get("EventSelectors", [])
                )
            )
        if cache[arn]:
            return True
    return False


def poll(c, spec, region, monitor):
    role = spec["readers"][region]
    actual = monitor.client("iam", config=CONFIG).get_role(
        RoleName=role["arn"].rsplit("/", 1)[-1]
    )["Role"]
    if (
        actual["RoleId"] != role["id"]
        or actual["Arn"] != role["arn"]
        or role["arn"] == spec["monitor"]["arn"]
        or canonical(actual["AssumeRolePolicyDocument"])
        != canonical(trust(spec["principal"], spec["external_id"]))
    ):
        raise ValueError("trust_changed")
    issued = int(time.time())
    reader, identity = assumed(spec, role, region)
    name = f"ostya-{c.binding}-events"
    url = f"https://sqs.{region}.amazonaws.com/{c.account}/{name}"
    sqs = reader.client("sqs", config=CONFIG)
    events = monitor.client("events", region_name=region, config=CONFIG)
    attrs = sqs.get_queue_attributes(
        QueueUrl=url,
        AttributeNames=["QueueArn", "SqsManagedSseEnabled", "RedrivePolicy", "Policy"],
    )["Attributes"]
    rule = events.describe_rule(Name=name)
    targets = events.list_targets_by_rule(Rule=name)
    if targets.get("NextToken"):
        raise ValueError("multiple_targets")
    check_feed(
        c.account, region, c.binding, role["arn"], attrs, rule, targets["Targets"]
    )
    service.expect_probe(c, region, identity["probe_request"], identity["Arn"], issued)
    drain_queue(c, region, sqs, url)


def drain_queue(c, region, sqs, url):
    """Drain short SQS batches without issuing a new STS probe per batch."""
    handles = set()
    for _ in range(10):
        messages = sqs.receive_message(
            QueueUrl=url, WaitTimeSeconds=1, MaxNumberOfMessages=10
        ).get("Messages", [])
        if not messages:
            break
        for message in messages:
            handle = message["ReceiptHandle"]
            if handle in handles:
                return
            handles.add(handle)

            def ack(receipt=handle):
                sqs.delete_message(QueueUrl=url, ReceiptHandle=receipt)

            service.receive(c, region, "queue", message["Body"], int(time.time()), ack)


def lookup(client):
    def fetch(start, end, token):
        extra = {"NextToken": token} if token else {}
        return client.lookup_events(
            StartTime=datetime.fromtimestamp(start, UTC),
            EndTime=datetime.fromtimestamp(end, UTC),
            MaxResults=50,
            **extra,
        )

    return fetch


def read_inventory(ec2):
    pages = []
    seen = set()
    args = {"AllRegions": True}
    while True:
        page = ec2.describe_regions(**args)
        pages.extend(page["Regions"])
        token = page.get("NextToken")
        if not token:
            return pages
        if token in seen or len(seen) > 100:
            raise ValueError("invalid_inventory_page")
        seen.add(token)
        args["NextToken"] = token


def collect(spec):
    if (
        not re.fullmatch("[0-9]{12}", spec["account"])
        or not re.fullmatch("[A-Za-z0-9_-]{32,96}", spec["external_id"])
        or UUID(spec["binding"]).version != 4
    ):
        raise ValueError("invalid_binding")
    # Invalidate proofs on trust changes without storing external IDs or credentials.
    config_hash = hashlib.sha256(json.dumps(spec, sort_keys=True).encode()).hexdigest()
    c = service.onboard(
        spec["tenant"],
        spec["provider"],
        spec["account"],
        spec["binding"],
        {**spec.get("policy", {}), "configuration": config_hash},
    )
    permission = "sts:AssumeRole or role identity"
    try:
        monitor, identity = assumed(spec, spec["monitor"], "us-east-1")
        permission = "ec2:DescribeRegions"
        regions = read_inventory(monitor.client("ec2", config=CONFIG))
    except (ClientError, KeyError, ValueError):
        service.refresh(c, {}, [], int(time.time()), permission + " unavailable")
        return False
    except Exception:
        service.refresh(c, {}, [], int(time.time()), "Inventory unavailable")
        return False
    c = service.refresh(c, identity, regions, int(time.time()))
    if c.inventory.get("error"):
        return False
    ok = True
    trail_cache = {}
    for region in c.inventory["regions"]:
        reason = None
        if region not in spec["readers"]:
            reason = "Regional feed missing"
        else:
            try:
                poll(c, spec, region, monitor)
            except Exception:
                reason = "Cannot verify reader, rule or queue"
            if not reason:
                try:
                    if not verified_trail(monitor, c.account, region, trail_cache):
                        reason = "CloudTrail management or global events unverified"
                except Exception:
                    reason = "Cannot verify CloudTrail logging and selectors"
        now = int(time.time())
        previous = c.feeds.get(region, {})
        # Use the last completed round trip, not simply successful polling,
        # to start gap recovery when an otherwise valid feed goes silent.
        stale = (
            now - previous.get("probe_at", previous.get("watch_since", now))
            >= HEARTBEAT
        )
        recovering = bool(
            stale
            or reason
            or previous.get("recovering")
            or now - previous.get("observed", now) >= HEARTBEAT
        )
        status = {
            "healthy": not reason,
            "observed": now,
            "reason": reason,
            "recovering": recovering,
        }
        if not recovering and previous.get("probe_at"):
            status["last_healthy"] = previous["probe_at"]
        service.feed_status(c, region, now, status)
        if recovering:
            ok = False
            try:
                state = service.repair(
                    c,
                    region,
                    now,
                    lookup(
                        monitor.client("cloudtrail", region_name=region, config=CONFIG)
                    ),
                    limit=10,
                )
                caught_up = (
                    state.get("through", 0) >= now - 180
                    and not state.get("token")
                    and not state.get("error")
                )
                service.feed_status(
                    c, region, now, {"recovering": not caught_up or bool(reason)}
                )
            except Exception:
                service.feed_status(
                    c, region, now, {"error": "History incomplete", "recovering": True}
                )
    if c.policy.get("entitled") is True:
        from .worker import consume

        consume(c, monitor)
    return ok
