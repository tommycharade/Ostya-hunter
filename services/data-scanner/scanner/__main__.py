"""One task, one fenced attempt. No raw exceptions or customer values on stdout."""

import json
import hashlib
import hmac
import logging
from uuid import uuid4
import os
import sys
import time

import boto3
import requests
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from scanner import PARSER, PROFILE
from scanner.scan import scan, failure


class Limit(Exception):
    pass


class Channel:
    def __init__(self):
        self.url = os.environ["CALLBACK"]
        if not self.url.startswith("https://"):
            raise ValueError
        self.route = os.environ.get("CALLBACK_ROUTE")
        self.key = os.environ["WORKER_KEY"].encode()
        self.task = requests.get(
            os.environ["ECS_CONTAINER_METADATA_URI_V4"] + "/task", timeout=3
        ).json()["TaskARN"]
        self.client = requests.Session()
        self.client.trust_env = False

    def send(self, op, **kwargs):
        body = json.dumps(
            dict(
                op=op,
                engine="rules-v1",
                run=os.environ["RUN"],
                attempt=os.environ["ATTEMPT"],
                task=self.task,
                **kwargs,
            ),
            separators=(",", ":"),
        ).encode()
        # Claims wait for an independent ECS observation by the controller.
        attempts = 10 if op == "claim" else 3
        for i in range(attempts):
            stamp = str(int(time.time()))
            signature = hmac.new(
                self.key, stamp.encode() + b"." + body, hashlib.sha256
            ).hexdigest()
            try:
                response = self.client.post(
                    self.url,
                    data=body,
                    headers={
                        "Content-Type": "application/json",
                        "Discovery-Time": stamp,
                        "Discovery-Signature": signature,
                        **({"Discovery-Route": self.route} if self.route else {}),
                    },
                    timeout=(4, 10),
                    allow_redirects=False,
                )
                if response.status_code == 200:
                    return response.json()
                if response.status_code < 500:
                    raise RuntimeError
            except requests.RequestException:
                pass
            if i + 1 < attempts:
                time.sleep(min(2**i, 8))
        raise RuntimeError


def verify_trust(sts, source, session_name, check):
    """The planned reader must reject both invalid identities before any read."""
    wrong = uuid4().hex
    if wrong == source["external"]:
        return False
    for extra in ({}, {"ExternalId": wrong}):
        check()
        try:
            sts.assume_role(
                RoleArn=source["role"],
                RoleSessionName=session_name,
                DurationSeconds=900,
                **extra,
            )
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "AccessDenied":
                raise
        else:
            return False
    return True


def expected_identity(identity, source, session_name):
    account = source["account"]
    role = source["role"].split("/")[-1]
    return identity["Account"] == account and (
        not source.get("managed")
        or identity.get("Arn")
        == f"arn:aws:sts::{account}:assumed-role/{role}/{session_name}"
    )


def preflight(api, s, check, checks):
    # No pagination, unmasking, parsing, persistence or fall-through to a scan.
    check()
    if s["kind"] == "logs":
        page = api.filter_log_events(
            logGroupName=s["name"], startTime=s["start"], endTime=s["end"] - 1, limit=1
        )
        events = page.get("events", [])
        if not events:
            return "INCONCLUSIVE" if page.get("nextToken") else "EMPTY"
        if len(events) != 1 or not s["start"] <= events[0]["timestamp"] < s["end"]:
            return "OUTSIDE_SCOPE"
        checks.update(read="PASS", decrypt="NOT_REQUIRED")
        return "ACCESS_OK"
    args = {"Bucket": s["name"], "ExpectedBucketOwner": s["account"]}
    if s.get("version"):
        args.update(Key=s["prefix"], VersionId=s["version"])
    else:
        page = api.list_objects_v2(**args, Prefix=s["prefix"], MaxKeys=1)
        if not page.get("Contents"):
            return "INCONCLUSIVE" if page.get("IsTruncated") else "EMPTY"
        item = page["Contents"][0]
        if not item["Key"].startswith(s["prefix"]):
            return "OUTSIDE_SCOPE"
        args.update(Key=item["Key"], IfMatch=item["ETag"])
        check()
    head = api.head_object(**args)
    encrypted = head.get("ServerSideEncryption", "").startswith("aws:kms")
    checks["decrypt"] = "UNKNOWN" if encrypted else "NOT_REQUIRED"
    if not head["ContentLength"]:
        return "ZERO_LENGTH"
    check()
    result = api.get_object(**args, Range="bytes=0-0")
    body = result["Body"]
    try:
        if result["ContentLength"] != 1 or len(body.read(1)) != 1:
            return "INCONCLUSIVE"
    finally:
        body.close()
    if encrypted:
        checks["decrypt"] = "PASS"
    checks["read"] = "PASS"
    return "ACCESS_OK"


class TrustError(Exception):
    pass


def main():
    logging.disable(logging.CRITICAL)
    channel = Channel()
    s = channel.send("claim")
    if os.environ["AWS_REGION"] != s["region"]:
        raise RuntimeError
    if s["intent"] != "validate" and (
        s.get("profile") != PROFILE or s.get("parser") != PARSER
    ):
        raise RuntimeError("Incompatible profile or parser")
    os.environ["LOCATOR_KEY"] = s["locator_key"]
    start = time.monotonic()
    checks = {
        "identity": "UNKNOWN",
        "network": "UNKNOWN",
        "read": "UNKNOWN",
        "decrypt": "UNKNOWN",
    }
    metrics = {"calls": 0, "retries": 0, "count": 0, "delivered": 0}

    def record(parsed, **kwargs):
        metrics["calls"] += 1
        if "events" in parsed:
            metrics["delivered"] += sum(
                len(event["message"].encode()) for event in parsed["events"]
            )
        metrics["retries"] += parsed.get("ResponseMetadata", {}).get("RetryAttempts", 0)

    def check():
        if time.monotonic() - start >= s["seconds"]:
            raise Limit
        channel.send("check")

    def emit(row):
        channel.send("unit", unit=row)
        metrics["count"] += 1

    validation = s["intent"] == "validate"
    managed_validation = s.get("managed") and validation
    if managed_validation:
        checks["trust"] = "UNKNOWN"
    cfg = Config(
        region_name=s["region"],
        connect_timeout=4,
        read_timeout=10,
        retries={"total_max_attempts": 1 if validation else 3, "mode": "standard"},
    )
    try:
        check()
        sts = boto3.client("sts", config=cfg)
        session_name = "discovery-" + os.environ["ATTEMPT"]
        if managed_validation:
            if not verify_trust(sts, s, session_name, check):
                raise TrustError
            checks["trust"] = "PASS"
            check()
        response = sts.assume_role(
            RoleArn=s["role"],
            ExternalId=s["external"],
            DurationSeconds=900 if validation else 3600,
            RoleSessionName=session_name,
        )
        credentials = response["Credentials"]
        session = boto3.Session(
            aws_access_key_id=credentials["AccessKeyId"],
            aws_secret_access_key=credentials["SecretAccessKey"],
            aws_session_token=credentials["SessionToken"],
            region_name=s["region"],
        )
        checks["network"] = "PASS"
        check()
        identity = session.client("sts", config=cfg).get_caller_identity()
        if not expected_identity(identity, s, session_name):
            checks["identity"] = "FAIL"
            reason = "WRONG_ACCOUNT"
        else:
            checks["identity"] = "PASS"
            api = session.client(s["kind"], config=cfg)
            api.meta.events.register("after-call.*.*", record)
            if validation:
                reason = preflight(api, s, check, checks)
            else:
                from scanner.detector import Detector

                reason = scan(
                    api,
                    s,
                    Detector(s["customer"], custom=s.get("custom", []))
                    if "custom" in s
                    else Detector(s["customer"]),
                    emit,
                    check,
                )
    except (ClientError, BotoCoreError) as exc:
        reason = failure(exc)
        if reason == "NETWORK_ERROR":
            checks["network"] = "FAIL"
        else:
            checks["network"] = "PASS"
            checks["read" if checks["identity"] == "PASS" else "identity"] = "FAIL"
    except TrustError:
        checks.update(trust="FAIL", network="PASS")
        reason = "TRUST_FAILED"
    except Limit:
        reason = "TIME_LIMIT"
    if validation:
        metrics["checks"] = checks
    metrics.update(reason=reason, elapsed=int(time.monotonic() - start))
    channel.send("manifest", manifest=metrics)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)
