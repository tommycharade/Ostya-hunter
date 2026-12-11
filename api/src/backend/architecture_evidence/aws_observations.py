"""Project sampled X-Ray parent-child calls onto a frozen workload selection."""

import json
import math
import re
from collections import defaultdict
from datetime import UTC, datetime
from itertools import islice

from architecture_evidence.contract import content_digest
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

_TRACE_ID = re.compile(r"1-[a-f0-9]{8}-[a-f0-9]{24}")
_SPAN_ID = re.compile(r"[a-f0-9]{16}")
_FUNCTION = re.compile(r"[A-Za-z0-9_-]{1,64}")
_LAMBDA_FUNCTION_ARN = re.compile(
    r"(?P<base>arn:[a-z0-9-]+:lambda:[a-z0-9-]+:[0-9]{12}:function:"
    r"(?P<name>[A-Za-z0-9_-]{1,64}))(?::(?:\$LATEST|[A-Za-z0-9_-]{1,128}))?"
)
_MAX_TRACES = 20
_MAX_SPANS = 400
_DENIED = {
    "AccessDenied",
    "AccessDeniedException",
    "UnauthorizedOperation",
    "UnrecognizedClientException",
}
_OPERATIONS = {
    "BatchGetItem",
    "BatchWriteItem",
    "DeleteItem",
    "GetItem",
    "PutItem",
    "Query",
    "Scan",
    "UpdateItem",
    "TransactGetItems",
    "TransactWriteItems",
    "Invoke",
    "PutEvents",
    "ReceiveMessage",
    "SendMessage",
    "SendMessageBatch",
    "StartExecution",
    "GetObject",
    "PutObject",
    "Publish",
    "DeleteMessage",
}


def _resources(snapshot, selected, region):
    catalog = defaultdict(set)
    anchors = set()
    account = snapshot["source"]["accountId"]
    for item in snapshot["resources"]:
        if item["id"] not in selected or item["region"] != region:
            continue
        native = item["nativeId"]
        catalog[("resource_arn", native)].add(item["id"])
        service, kind = item["service"], item["kind"]
        if service == "lambda" and kind == "function":
            arn = _LAMBDA_FUNCTION_ARN.fullmatch(native)
            if arn:
                catalog[("function_arn", arn["base"])].add(item["id"])
            name = arn["name"] if arn else native
            if _FUNCTION.fullmatch(name):
                catalog[("function_name", name)].add(item["id"])
                mode = item.get("tracingMode", "unknown")
                anchors.add((mode != "active", name, native, item["id"], mode))
        if service == "dynamodb" and kind == "table" and ":table/" in native:
            catalog[("table_name", native.split(":table/", 1)[1])].add(item["id"])
        if service == "sqs" and kind == "queue" and native.startswith("arn:"):
            domain = "amazonaws.com.cn" if region.startswith("cn-") else "amazonaws.com"
            catalog[
                (
                    "queue_url",
                    f"https://sqs.{region}.{domain}/{account}/{native.rsplit(':', 1)[-1]}",
                )
            ].add(item["id"])
    return catalog, sorted(anchors)


def has_trace_anchor(snapshot, selected, region):
    return bool(_resources(snapshot, set(selected), region)[1])


def _match(aws, origin, catalog, account):
    if not isinstance(aws, dict) or aws.get("account_id", account) != account:
        return None
    # An ARN, when supplied, is authoritative even if another field matches by name.
    if isinstance(aws.get("resource_arn"), str):
        matches = catalog.get(("resource_arn", aws["resource_arn"]), ())
        return next(iter(matches)) if len(matches) == 1 else None
    function_arn = aws.get("function_arn")
    if origin == "AWS::Lambda::Function" and isinstance(function_arn, str):
        arn = _LAMBDA_FUNCTION_ARN.fullmatch(function_arn)
        matches = catalog.get(("function_arn", arn["base"]), ()) if arn else ()
        return next(iter(matches)) if len(matches) == 1 else None
    matches = set()
    for field in ("function_name", "table_name", "queue_url"):
        if isinstance(aws.get(field), str):
            resolved = catalog.get((field, aws[field]), ())
            if len(resolved) == 1:
                matches.update(resolved)
    return next(iter(matches)) if len(matches) == 1 else None


def _spans(documents, catalog, account):
    rows = {}
    rejected = set()
    partial = False

    def visit(row, parent=None, depth=0):
        nonlocal partial
        if not isinstance(row, dict):
            return
        if len(rows) + len(rejected) >= _MAX_SPANS or depth > 10:
            partial = True
            return
        identity, start, end = row.get("id"), row.get("start_time"), row.get("end_time")
        if (
            not isinstance(identity, str)
            or not _SPAN_ID.fullmatch(identity)
            or not all(
                type(value) in (int, float)
                and 0 < value < 4_102_444_800
                and math.isfinite(value)
                for value in (start, end)
            )
            or end < start
        ):
            partial = True
            return
        aws = row.get("aws")
        action = aws.get("operation") if isinstance(aws, dict) else None
        action = (
            action
            if isinstance(action, str) and action in _OPERATIONS
            else "Call service"
        )
        provided_parent = row.get("parent_id")
        parent_id = (
            provided_parent
            if isinstance(provided_parent, str) and _SPAN_ID.fullmatch(provided_parent)
            else parent
        )
        resource = _match(aws, row.get("origin"), catalog, account)
        span = (resource, parent_id, start, end, action)
        if identity in rows and rows[identity] != span:
            rows.pop(identity)
            rejected.add(identity)
            partial = True
        elif identity not in rejected:
            rows[identity] = span
        subsegments = row.get("subsegments")
        if isinstance(subsegments, list):
            if len(subsegments) > _MAX_SPANS:
                partial = True
            for child in subsegments[:_MAX_SPANS]:
                visit(child, identity, depth + 1)
                if len(rows) + len(rejected) >= _MAX_SPANS:
                    partial = True
                    break

    for item in islice(documents, 60):
        document = item.get("Document")
        if isinstance(document, str) and len(document) <= 130_000:
            try:
                visit(json.loads(document))
            except (ValueError, RecursionError):
                partial = True
        else:
            partial = True
    return rows, partial


def _read(client, anchor, start, end, report):
    ids = {}
    page = None
    for _ in range(3):
        response = client.get_trace_summaries(
            StartTime=start,
            EndTime=end,
            Sampling=True,
            FilterExpression=f'service("{anchor}")',
            **({"NextToken": page} if page else {}),
        )
        for item in response.get("TraceSummaries", []):
            identity = item.get("Id")
            if isinstance(identity, str) and _TRACE_ID.fullmatch(identity):
                ids[identity] = None
            if len(ids) >= _MAX_TRACES:
                report["partial"] = True
                break
        page = response.get("NextToken")
        if len(ids) >= _MAX_TRACES or not page:
            break
    report["partial"] |= bool(page)
    references = list(ids)
    for offset in range(0, len(references), 5):
        batch = references[offset : offset + 5]
        response = client.batch_get_traces(TraceIds=batch)
        returned = set()
        for trace in response.get("Traces", []):
            identity = trace.get("Id")
            if (
                isinstance(identity, str)
                and identity in batch
                and identity not in returned
            ):
                returned.add(identity)
                yield trace.get("Segments", [])
        report["partial"] |= len(returned) < len(batch)


def _calls(spans, start, end, anchor):
    if not any(resource == anchor for resource, *_ in spans.values()):
        return [], len(spans)
    projection = []
    unresolved = 0
    for resource, parent_id, moment, finished, action in sorted(
        spans.values(), key=lambda row: row[2]
    ):
        parent = spans.get(parent_id)
        if resource is None or (parent_id and (not parent or parent[0] is None)):
            unresolved += 1
        elif (
            parent and parent[0] != resource and max(start, parent[2]) <= moment <= end
        ):
            projection.append(
                {
                    "from": parent[0],
                    "to": resource,
                    "action": action,
                    "at": datetime.fromtimestamp(moment, UTC).isoformat(),
                    "durationMs": round((finished - moment) * 1000),
                }
            )
    return projection, unresolved


def collect_observations(session, snapshot, selected, region, start, end):
    report = {
        "source": "AWS X-Ray",
        "region": region,
        "start": start.isoformat(),
        "end": end.isoformat(),
        "status": "unavailable",
        "samples": 0,
        "unresolved": 0,
        "matchedResources": [],
        "partial": False,
        "sequences": [],
    }
    catalog, anchors = _resources(snapshot, set(selected), region)
    if not anchors:
        report["status"] = "no-supported-anchor"
        return report
    _, anchor, _, anchor_id, mode = anchors[0]
    report["anchor"] = {"resourceId": anchor_id, "tracingMode": mode}
    client = session.client(
        "xray",
        region_name=region,
        config=Config(connect_timeout=3, read_timeout=5, retries={"max_attempts": 0}),
    )
    signatures = set()
    matched_resources = set()
    account = snapshot["source"]["accountId"]
    try:
        for documents in _read(client, anchor, start, end, report):
            report["samples"] += 1
            spans, partial = _spans(documents, catalog, account)
            matched_resources.update(
                resource for resource, *_ in spans.values() if resource is not None
            )
            calls, unresolved = _calls(
                spans, start.timestamp(), end.timestamp(), anchor_id
            )
            report["unresolved"] += unresolved
            report["partial"] |= partial or len(calls) > 30
            calls = calls[:30]
            if not calls:
                continue
            signature = content_digest(
                [[item["from"], item["to"], item["action"]] for item in calls]
            )
            if signature in signatures:
                continue
            signatures.add(signature)
            if len(report["sequences"]) < 3:
                for index, call in enumerate(calls):
                    call["id"] = "trace-" + content_digest(
                        [report["start"], signature, index, call]
                    )
                report["sequences"].append(calls)
            else:
                report["partial"] = True
    except ClientError as error:
        report["status"] = (
            "denied"
            if error.response.get("Error", {}).get("Code") in _DENIED
            else "unavailable"
        )
        report["partial"] |= bool(report["samples"])
        return report
    except BotoCoreError:
        report["partial"] |= bool(report["samples"])
        return report
    finally:
        report["matchedResources"] = sorted(matched_resources)
    report["status"] = (
        "observed"
        if report["sequences"]
        else "unresolved"
        if report["samples"]
        else "empty"
    )
    return report
