"""Bounded current-object or pinned-version and masked event readers."""

import hashlib
import hmac
import json
import os
import signal
from contextlib import closing

from botocore.exceptions import BotoCoreError, ClientError
from scanner.extract import MAX_BYTES, inspect

FORMATS = {
    "txt": "text",
    "log": "text",
    "csv": "csv",
    "json": "json",
    "jsonl": "jsonl",
    "ndjson": "jsonl",
}
ERRORS = {
    "AccessDenied": "DENIED",
    "AccessDeniedException": "DENIED",
    "403": "DENIED",
    "KMSAccessDeniedException": "KMS_DENIED",
    "PreconditionFailed": "SOURCE_CHANGED",
    "NoSuchKey": "SOURCE_CHANGED",
    "404": "SOURCE_CHANGED",
    "NoSuchVersion": "SOURCE_CHANGED",
    "InvalidObjectState": "ARCHIVED",
    "ThrottlingException": "THROTTLED",
    "SlowDown": "THROTTLED",
}
LOCAL_KEY = os.urandom(32)


def ref(*parts):
    return hmac.new(
        os.environ.get("LOCATOR_KEY", "").encode() or LOCAL_KEY,
        json.dumps(parts, default=str).encode(),
        hashlib.sha256,
    ).hexdigest()


def failure(exc):
    if isinstance(exc, ClientError):
        return ERRORS.get(exc.response["Error"]["Code"], "READ_ERROR")
    return "NETWORK_ERROR"


def pages(api, s, check):
    token = None
    seen = set()
    for _ in range(200):
        check()
        if s["kind"] == "logs":
            page = api.filter_log_events(
                logGroupName=s["name"],
                startTime=s["start"],
                endTime=s["end"] - 1,
                limit=min(100, s["units"]),
                **({"nextToken": token} if token else {}),
            )
            for event in page.get("events", []):
                yield event
            token = page.get("nextToken")
        elif s.get("version"):
            yield {"Key": s["prefix"], "VersionId": s["version"]}
            return
        else:
            page = api.list_objects_v2(
                Bucket=s["name"],
                Prefix=s["prefix"],
                ExpectedBucketOwner=s["account"],
                MaxKeys=min(100, s["units"]),
                **({"ContinuationToken": token} if token else {}),
            )
            yield from page.get("Contents", [])
            token = page.get("NextContinuationToken")
            if page.get("IsTruncated") and not token:
                raise ValueError
        if not token:
            return
        if token in seen:
            raise ValueError
        seen.add(token)
    raise ValueError


def read(api, s, obj, row, left, check):
    if s["kind"] == "logs":
        raw = obj["message"].encode()
        fmt = "json" if raw.lstrip().startswith((b"{", b"[")) else "text"
        row.update(timestamp=obj["timestamp"], ingestion=obj.get("ingestionTime", 0))
        if not s["start"] <= obj["timestamp"] < s["end"]:
            return "OUTSIDE_WINDOW"
        if len(raw) > left:
            return "BYTE_LIMIT"
    else:
        key = obj["Key"]
        if not key.startswith(s["prefix"]) or s.get("version") and key != s["prefix"]:
            return "OUTSIDE_SCOPE"
        fmt = FORMATS.get(key.rpartition(".")[2].lower())
        if not fmt:
            return "UNSUPPORTED"
        args = {"Bucket": s["name"], "Key": key, "ExpectedBucketOwner": s["account"]}
        if s.get("version"):
            args["VersionId"] = s["version"]
        else:
            args["IfMatch"] = obj["ETag"]
        check()
        head = api.head_object(**args)
        size = head["ContentLength"]
        if size != obj.get("Size", size) or head.get("LastModified") != obj.get(
            "LastModified", head.get("LastModified")
        ):
            return "SOURCE_CHANGED"
        version = head.get("VersionId")
        row["version"] = ref(version, head.get("LastModified"), size, obj.get("ETag"))
        if version and version != "null":
            args["VersionId"] = version
        if head.get("ContentEncoding", "identity") != "identity":
            return "UNSUPPORTED"
        if size > MAX_BYTES:
            return "OVERSIZE"
        if size > left:
            return "BYTE_LIMIT"
        check()
        response = api.get_object(**args)
        with closing(response["Body"]) as stream:
            raw = stream.read(size + 1)
            row["bytes"] = len(raw)
        if (
            len(raw) != size
            or response.get("VersionId") != version
            or head.get("LastModified") != response.get("LastModified")
        ):
            return "SOURCE_CHANGED"
    row.update(bytes=len(raw), format=fmt)
    return raw


def timeout(*_):
    raise TimeoutError


def scan(api, s, detector, emit, check):
    left = s["bytes"]
    seen = set()
    try:
        for obj in pages(api, s, check):
            token = (
                ref(s["name"], obj["Key"])
                if s["kind"] == "s3"
                else ref(s["name"], obj["logStreamName"], obj["eventId"])
            )
            if token in seen:
                if s["kind"] == "s3":
                    return "SOURCE_CHANGED"
                continue
            if s["kind"] == "s3" and not obj["Key"].startswith(s["prefix"]):
                return "OUTSIDE_SCOPE"
            if len(seen) >= s["units"]:
                return "UNIT_LIMIT"
            seen.add(token)
            row = {
                "locator": token,
                "version": ref(
                    obj.get("VersionId"),
                    obj.get("ETag"),
                    obj.get("LastModified"),
                    obj.get("eventId"),
                ),
                "bytes": 0,
                "hits": [],
                "fields": 0,
            }
            if s["kind"] == "logs":
                row.update(
                    timestamp=obj["timestamp"], ingestion=obj.get("ingestionTime", 0)
                )
            if s["mode"] == "sample" and int(token[:2], 16) >= 64:
                row["outcome"] = "SAMPLED_OUT"
            else:
                try:
                    raw = read(api, s, obj, row, left, check)
                    if isinstance(raw, str):
                        row["outcome"] = raw
                    else:
                        old = signal.signal(signal.SIGALRM, timeout)
                        signal.alarm(20)
                        try:
                            row.update(inspect(raw, row["format"], detector))
                        finally:
                            signal.alarm(0)
                            signal.signal(signal.SIGALRM, old)
                except TimeoutError:
                    row["outcome"] = "PARSER_TIMEOUT"
                except (BotoCoreError, ClientError) as exc:
                    row["outcome"] = failure(exc)
            emit(row)
            left -= row["bytes"]
            if row["outcome"] in (
                "BYTE_LIMIT",
                "NETWORK_ERROR",
                "THROTTLED",
                "OUTSIDE_SCOPE",
            ):
                return row["outcome"]
    except (BotoCoreError, ClientError) as exc:
        return failure(exc)
    except (KeyError, ValueError):
        return "ENUMERATION_ERROR"
    return "END"
