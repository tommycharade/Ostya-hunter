"""One task, one fenced attempt. No raw exceptions or customer values on stdout."""

import json
import hashlib
import hmac
import logging
import os
import sys
import time

import boto3
import requests
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from scanner import PARSER, PROFILE
from scanner.scan import scan, failure, pages


class Limit(Exception):
    pass


class Channel:
    def __init__(self):
        self.url = os.environ["CALLBACK"]
        if not self.url.startswith("https://"):
            raise ValueError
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


def preflight(api, s, check, checks):
    obj = next(pages(api, s, check), None)
    if obj is None:
        return "EMPTY"
    if s["kind"] == "s3":
        key = obj["Key"]
        if not key.startswith(s["prefix"]):
            return "OUTSIDE_SCOPE"
        args = {"Bucket": s["name"], "Key": key, "ExpectedBucketOwner": s["account"]}
        if s.get("version"):
            args["VersionId"] = s["version"]
        else:
            args["IfMatch"] = obj["ETag"]
        check()
        head = api.head_object(**args)
        encrypted = head.get("ServerSideEncryption", "").startswith("aws:kms")
        if encrypted:
            checks["decrypt"] = "UNKNOWN"
        check()
        if head["ContentLength"]:
            args["Range"] = "bytes=0-0"
        result = api.get_object(**args)
        result["Body"].close()
        checks["decrypt"] = (
            "PASS"
            if encrypted and head["ContentLength"]
            else "UNKNOWN"
            if encrypted
            else "NOT_REQUIRED"
        )
    checks["read"] = "PASS"
    return "ACCESS_OK"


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
    cfg = Config(
        region_name=s["region"],
        connect_timeout=4,
        read_timeout=10,
        retries={"total_max_attempts": 3, "mode": "standard"},
    )
    try:
        check()
        sts = boto3.client("sts", config=cfg)
        response = sts.assume_role(
            RoleArn=s["role"],
            ExternalId=s["external"],
            DurationSeconds=3600,
            RoleSessionName="discovery-" + os.environ["ATTEMPT"],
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
        if (
            session.client("sts", config=cfg).get_caller_identity()["Account"]
            != s["account"]
        ):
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

                reason = scan(api, s, Detector(s["customer"]), emit, check)
    except (ClientError, BotoCoreError) as exc:
        reason = failure(exc)
        if reason == "NETWORK_ERROR":
            checks["network"] = "FAIL"
        else:
            checks["network"] = "PASS"
            checks["read" if checks["identity"] == "PASS" else "identity"] = "FAIL"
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
