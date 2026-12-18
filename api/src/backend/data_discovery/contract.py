"""Shared ingestion and publication checks for signed scanner output."""

import re

REASONS = {
    "END",
    "DENIED",
    "KMS_DENIED",
    "READ_ERROR",
    "NETWORK_ERROR",
    "SOURCE_CHANGED",
    "ENUMERATION_ERROR",
    "OUTSIDE_SCOPE",
    "THROTTLED",
    "UNIT_LIMIT",
    "BYTE_LIMIT",
    "TIME_LIMIT",
    "ARCHIVED",
}
OUTCOMES = (REASONS - {"END", "ENUMERATION_ERROR", "UNIT_LIMIT", "TIME_LIMIT"}) | {
    "OUTSIDE_WINDOW",
    "PARSER_TIMEOUT",
    "SAMPLED_OUT",
    "UNSUPPORTED",
    "OVERSIZE",
    "MALFORMED",
    "FIELD_LIMIT",
    "MATCH_LIMIT",
    "FULL",
}
ENTITIES = {"UK_NINO", "EMAIL_ADDRESS", "UK_POSTCODE", "CREDIT_CARD", "IBAN_CODE"}


def require(condition):
    if not condition:
        raise ValueError("Invalid workload message")


def integer(n, limit):
    return type(n) is int and 0 <= n <= limit


def validate_unit(row, scope, run=None):
    require(
        set(row)
        <= set(
            "outcome locator version bytes fields hits timestamp ingestion format".split()
        )
    )
    require(
        row["outcome"] in OUTCOMES
        and integer(row["bytes"], 2097153)
        and integer(row["fields"], 10000)
    )
    for key in ("locator", "version"):
        require(re.fullmatch("[a-f0-9]{64}", row[key]))
    require(row.get("format", "text") in ("csv", "json", "jsonl", "text"))
    for key in ("timestamp", "ingestion"):
        require(integer(row.get(key, 0), 10**14))
    require(isinstance(row["hits"], list) and len(row["hits"]) <= 500)
    for hit in row["hits"]:
        require(set(hit) == {"entity", "offset", "position", "score"})
        require(
            hit["entity"] in ENTITIES
            or (
                run is not None
                and run.policy_id
                and hit["entity"] in run.policy.settings.get("detector_labels", {})
            )
            or (scope.get("customer") and hit["entity"] == "CUSTOMER_ID")
        )
        require(
            type(hit["score"]) in (float, int)
            and 0 <= hit["score"] <= 1
            and integer(hit["offset"], 2097152)
        )
        require(
            isinstance(hit["position"], list)
            and 0 < len(hit["position"]) <= 24
            and all(integer(n, 2097152) for n in hit["position"])
        )

    if run is None:
        return
    policy = run.policy.settings
    require(scope == policy["scope"] and policy["mode"] in ("full", "sample"))
    outcome = row["outcome"]
    skipped = policy["mode"] == "sample" and int(row["locator"][:2], 16) >= 64
    require((outcome == "SAMPLED_OUT") == skipped)
    if scope["kind"] == "logs":
        require("timestamp" in row and "ingestion" in row)
        inside = run.context["start"] <= row["timestamp"] < run.context["end"]
        require(inside or outcome in ("OUTSIDE_WINDOW", "SAMPLED_OUT"))
        require(not inside or outcome != "OUTSIDE_WINDOW")
        require(row.get("format", "text") in ("json", "text"))
        require(
            outcome
            not in {"ARCHIVED", "UNSUPPORTED", "SOURCE_CHANGED", "OUTSIDE_SCOPE"}
        )
    else:
        require(scope["kind"] == "s3" and outcome != "OUTSIDE_WINDOW")
        require("timestamp" not in row and "ingestion" not in row)
    if outcome in {"FULL", "FIELD_LIMIT", "MATCH_LIMIT", "MALFORMED"}:
        require("format" in row and row["bytes"] <= 2097152)
        require(row["fields"] <= row["bytes"])
        require(all(hit["offset"] < row["bytes"] for hit in row["hits"]))
        require(not row["hits"] or row["fields"] or outcome == "MATCH_LIMIT")
        require(outcome != "MATCH_LIMIT" or len(row["hits"]) == 500)
        require(outcome != "FIELD_LIMIT" or row["fields"] == 10000)
    else:
        require(not row["hits"] and not row["fields"])
        require(
            not row["bytes"]
            or outcome in {"SOURCE_CHANGED", "PARSER_TIMEOUT", "OVERSIZE"}
        )


def validate_manifest(manifest, run):
    require(
        set(manifest)
        <= {
            "count",
            "reason",
            "checks",
            "elapsed",
            "calls",
            "retries",
            "delivered",
        }
    )
    require(
        integer(manifest["count"], 1000)
        and manifest["count"] == run.summary.get("selected", 0)
    )
    for key in ("elapsed", "calls", "retries"):
        require(integer(manifest.get(key, 0), 100000))
    require(integer(manifest.get("delivered", 0), 1073741824))
    if run.intent == "validate":
        require(manifest["count"] == 0)
        checks = manifest["checks"]
        managed = run.source.scope.get("managed")
        fields = {"identity", "network", "read", "decrypt"}
        if managed:
            fields.add("trust")
            require(
                run.context.get("probe_confirmed") is True
                and run.context.get("runtime") == run.source.scope.get("runtime")
            )
        require(
            set(checks) == fields
            and all(
                v in ("PASS", "UNKNOWN", "FAIL", "NOT_REQUIRED")
                for v in checks.values()
            )
        )
        require(
            manifest["reason"]
            in REASONS
            | {
                "ACCESS_OK",
                "EMPTY",
                "WRONG_ACCOUNT",
                "ZERO_LENGTH",
                "INCONCLUSIVE",
                "TRUST_FAILED",
            }
        )
        if manifest["reason"] == "ACCESS_OK":
            if managed:
                require(
                    checks["trust"] == "PASS"
                    and checks["decrypt"] in ("PASS", "NOT_REQUIRED")
                )
            require(all(checks[k] == "PASS" for k in ("identity", "network", "read")))
    else:
        require(manifest["reason"] in REASONS and "checks" not in manifest)
