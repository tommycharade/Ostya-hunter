"""Threat Modeller input redaction and independent result validation."""

import json
import re
from pathlib import Path

from architecture_evidence.contract import canonical_bytes, content_digest
from jsonschema import Draft202012Validator

PROFILE = "aws-stride-v1"
MAX_PROJECTION_BYTES = 18 * 1024
MAX_RESULT_BYTES = 48 * 1024

_SERVICES = frozenset(
    """
    acm alb apigateway autoscaling cloudformation cloudfront cloudtrail cloudwatch cognito
    dynamodb ec2 ecr ecs eks elb elbv2 events eventbridge iam internet lambda kms logs
    nat-gateway network rds route53 s3 secretsmanager sns sqs states stepfunctions vpc waf wafv2
    """.split()
)
_KINDS = frozenset(
    """
    api application-load-balancer bucket cluster distribution endpoint event-bus function
    gateway instance internet internet-gateway key listener load-balancer network-load-balancer
    queue rest-api role rule security-group service state-machine subnet table topic vpc
    """.split()
)
_FLOW_KINDS = {"request", "event", "failure", "placement", "configuration", "observed"}
_METHODS = {"ANY", "DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"}
_ROUTE_EXPOSURE = re.compile(
    r"^([A-Z]+) (/\S*) is (?:now )?intentionally (public|private)(?:\.(?:\s|$)|$)",
    re.IGNORECASE,
)
_VERDICTS = {"PASS", "FAIL", "MANUAL", "UNKNOWN", "NOT_APPLICABLE", "ERROR"}
_SEVERITIES = {"critical", "high", "medium", "low", "informational"}
_STATES = {"observed", "proposed", "removed"}
_CHECK_SIGNALS = {
    "apigateway_restapi_authorizers_enabled": "api-authorizer-check",
    "s3_bucket_public_access": "bucket-public-access-check",
    "s3_bucket_level_public_access_block": "bucket-public-access-block-check",
    "s3_bucket_default_encryption": "bucket-encryption-check",
    "iam_role_cross_service_confused_deputy_prevention": "role-trust-check",
}
_VALIDATOR = Draft202012Validator(
    json.loads(Path(__file__).with_name("threat-result-v1.json").read_text())
)


class ProjectionError(ValueError):
    """Inputs or candidate output do not meet the threat-review contract."""


def _enum(value, permitted, default="unknown"):
    return value if isinstance(value, str) and value in permitted else default


def _declared_exposure(graph):
    # Saved confirmations are free text. Project only an explicit declaration
    # for a method and path, without sending the text or path to the model.
    declarations = {}
    for confirmation in graph.get("confirmations", ()):
        match = _ROUTE_EXPOSURE.match(confirmation["behavior"].strip())
        if match:
            method, path, exposure = match.groups()
            declarations[confirmation["resourceId"], method.upper(), path] = (
                exposure.lower()
            )
    return declarations


def freeze_threat_input(revision, snapshot, *, scan_current, finding_checks=None):
    graph = revision.get("graph", {})
    if graph.get("cloud") != "aws":
        raise ProjectionError("This review profile requires an AWS design.")
    nodes = [
        node for node in graph.get("resources", ()) if node.get("state") != "removed"
    ]
    if not nodes:
        raise ProjectionError("The revision has no active components to review.")
    if len(nodes) > 80 or len(graph.get("relationships", ())) > 160:
        raise ProjectionError("Choose a smaller design revision for this review.")

    aliases = {node["id"]: f"n{idx}" for idx, node in enumerate(nodes, 1)}
    refs = {}
    components = []
    flows = []
    declarations = _declared_exposure(graph)
    for node in nodes:
        source = node["source"]
        alias = aliases[node["id"]]
        state = _enum(node.get("state"), _STATES)
        refs[alias] = {"kind": "component", "id": node["id"], "state": state}
        placement = source.get("placement", {})
        component = {
            "id": alias,
            "service": _enum(source.get("service"), _SERVICES),
            "type": _enum(source.get("kind"), _KINDS),
            "state": state,
        }
        network = [
            aliases[key]
            for key in (placement.get("vpc"), placement.get("subnet"))
            if key in aliases
        ]
        if network:
            component["networkBoundaries"] = network
        components.append(component)

    for edge in graph.get("relationships", ()):
        if edge.get("state") == "removed":
            continue
        source = edge["source"]
        origin, destination = (
            aliases.get(source["source"]),
            aliases.get(source["target"]),
        )
        if not origin or not destination:
            continue
        alias = f"e{len(flows) + 1}"
        refs[alias] = {
            "kind": "flow",
            "id": edge["id"],
            "components": [origin, destination],
            "state": _enum(edge.get("state"), _STATES),
        }
        row = {
            "id": alias,
            "source": origin,
            "target": destination,
            "kind": _enum(source.get("kind"), _FLOW_KINDS),
            "state": refs[alias]["state"],
        }
        settings = source.get("settings", {})
        method = _enum(settings.get("method"), _METHODS, None)
        if method:
            row["method"] = method
            path = settings.get("path")
            if row["kind"] == "request" and isinstance(path, str):
                exposure = declarations.get((source["source"], method, path))
                if exposure:
                    row["declaredExposure"] = exposure
        flows.append(row)

    gaps = [
        "authentication-unverified",
        "classification-unverified",
        "reachability-unverified",
    ]
    if graph.get("questions"):
        gaps.append("design-questions-open")
    observations = []
    if snapshot is None:
        gaps.append("snapshot-unavailable")
    else:
        if not scan_current:
            gaps.append("snapshot-stale")
        if any(
            row["status"] not in {"collected", "empty"}
            for row in snapshot.get("coverage", ())
        ):
            gaps.append("scan-coverage-partial")

        for observation in snapshot.get("assessments", ()):
            target = aliases.get(observation["resourceId"])
            verdict = _enum(observation.get("status"), _VERDICTS)
            if not target or refs[target]["state"] != "observed" or verdict != "FAIL":
                continue
            if len(observations) == 80:
                gaps.append("scan-findings-truncated")
                break
            alias = f"f{len(observations) + 1}"
            observations.append(
                {
                    "id": alias,
                    "target": target,
                    "verdict": verdict,
                    "severity": _enum(observation.get("severity"), _SEVERITIES),
                    "signal": _CHECK_SIGNALS.get(
                        (finding_checks or {}).get(observation["findingId"]),
                        "scanner-finding",
                    ),
                }
            )
            refs[alias] = {
                "kind": "finding",
                "id": observation["findingId"],
                "target": target,
            }
        if snapshot.get("assessmentCoverage") != "mapped":
            gaps.append("finding-mapping-incomplete")

    projection = {
        "profile": PROFILE,
        "components": components,
        "flows": flows,
        "observations": observations,
        "gaps": gaps,
    }
    if len(canonical_bytes(projection)) > MAX_PROJECTION_BYTES:
        raise ProjectionError("Choose a smaller design revision for this review.")
    return projection, refs


def _target_ref(alias, refs):
    target = refs.get(alias)
    if not target or target["kind"] not in {"component", "flow"}:
        raise ProjectionError("The review cites an unknown architecture target.")
    return target


def _evidence_for(target, refs, aliases):
    scope = _target_ref(target, refs)
    related = {target, *scope.get("components", ())}
    evidence = []
    for alias in dict.fromkeys(aliases):
        ref = refs.get(alias)
        if not ref or (alias not in related and ref.get("target") not in related):
            raise ProjectionError(
                "The review cites evidence outside the target's scope."
            )
        evidence.append({"kind": ref["kind"], "id": ref["id"]})
    return evidence


def normalise_assessment(candidate, refs, gaps):
    if not _VALIDATOR.is_valid(candidate):
        raise ProjectionError("The review returned an invalid result.")
    if (
        len(canonical_bytes(candidate)) > MAX_RESULT_BYTES
        or len(candidate["threats"]) > 24
        or len(candidate["questions"]) > 20
    ):
        raise ProjectionError("The review exceeded its result limit.")
    threats = []
    fingerprints = set()
    for item in candidate["threats"]:
        target = _target_ref(item["target"], refs)
        if len(item["title"]) > 160 or not item["title"].strip():
            raise ProjectionError("The review returned an invalid title.")
        fingerprint = content_digest(
            [target["kind"], target["id"], item["category"], item["pattern"]]
        )
        if fingerprint in fingerprints:
            raise ProjectionError(
                "The review returned overlapping scenarios for a target."
            )
        fingerprints.add(fingerprint)
        threats.append(
            {
                **item,
                "target": {"kind": target["kind"], "id": target["id"]},
                "evidence": _evidence_for(item["target"], refs, item["evidence"]),
                "fingerprint": fingerprint,
            }
        )
    questions = []
    for item in candidate["questions"]:
        target = _target_ref(item["target"], refs)
        questions.append(
            {
                "question": item["question"],
                "target": {"kind": target["kind"], "id": target["id"]},
            }
        )
    return {
        "schemaVersion": 1,
        "summary": candidate["summary"],
        "threats": threats,
        "questions": questions,
        "coverage": "partial" if gaps else "complete",
        "gaps": gaps,
    }


def compare_assessments(assessment, baseline):
    old = {row["fingerprint"]: row for row in baseline["threats"]}
    current = {row["fingerprint"]: row for row in assessment["threats"]}
    changes = ("severity", "confidence", "evidence")
    return {
        "new": [key for key in current if key not in old],
        "changed": [
            key
            for key, row in current.items()
            if key in old and any(row[field] != old[key][field] for field in changes)
        ],
        "unchanged": [
            key
            for key, row in current.items()
            if key in old and all(row[field] == old[key][field] for field in changes)
        ],
        "noLongerObserved": [key for key in old if key not in current],
        "coverageChanged": (
            assessment["coverage"] != baseline["coverage"]
            or set(assessment["gaps"]) != set(baseline["gaps"])
        ),
    }
