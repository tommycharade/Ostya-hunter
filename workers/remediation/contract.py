"""Frozen input for the CloudFormation remediation worker."""

import difflib
import hashlib
import json
import re
from dataclasses import dataclass, fields
from uuid import UUID

MAX_TEMPLATE_BYTES = 48 * 1024
PROFILE = "aws-cfn-s3-block-public-access-v1"
CONTROL = "PublicAccessBlockConfiguration"
BLOCK_FLAGS = (
    "BlockPublicAcls",
    "IgnorePublicAcls",
    "BlockPublicPolicy",
    "RestrictPublicBuckets",
)
_SUPPORTED_CHECKS = {"s3_bucket_public_access", "s3_bucket_level_public_access_block"}
_SAFE_PATH = re.compile(
    r"(?:[A-Za-z0-9][A-Za-z0-9_.-]*/)*[A-Za-z0-9][A-Za-z0-9_.-]*\.json"
)
_BUCKET_ARN = re.compile(
    r"arn:(?:aws|aws-us-gov|aws-cn):s3:::[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]"
)


class ProposalBlocked(ValueError):
    """The source needs a maintainer decision before a patch can be proposed."""

    def __init__(self, code: str, detail: str):
        super().__init__(detail)
        self.code = code


@dataclass(frozen=True, slots=True)
class ProposalScope:
    """One authorised source binding and its saved finding."""

    finding_id: UUID
    snapshot_id: UUID
    revision_id: UUID
    check_id: str
    finding_state: str
    resource_arn: str
    repository: str
    base_commit: str
    template_path: str
    source_sha256: str
    logical_id: str
    access_intent: str

    @property
    def bucket_name(self) -> str:
        return self.resource_arn.rsplit(":::", 1)[1]

    @classmethod
    def from_json(cls, raw: bytes) -> "ProposalScope":
        try:
            value = json.loads(raw, object_pairs_hook=_unique_members)
        except (ValueError, RecursionError) as error:
            raise ProposalBlocked(
                "invalid-scope", "Use a JSON manifest with unique keys."
            ) from error
        return cls.from_manifest(value)

    @classmethod
    def from_manifest(cls, data: dict) -> "ProposalScope":
        expected = {field.name for field in fields(cls)}
        if not isinstance(data, dict) or set(data) != expected:
            raise ProposalBlocked(
                "invalid-scope", "The scope must contain one exact source binding."
            )
        if any(not isinstance(value, str) for value in data.values()):
            raise ProposalBlocked(
                "invalid-scope", "Source binding fields must be strings."
            )
        if data["check_id"] not in _SUPPORTED_CHECKS or data["finding_state"] != "FAIL":
            raise ProposalBlocked(
                "unsupported-finding", "Select a failed S3 public access finding."
            )
        if not re.fullmatch(r"[a-f0-9]{40}", data["base_commit"]):
            raise ProposalBlocked(
                "unresolved-base", "Source must be pinned to a complete Git commit."
            )
        if not re.fullmatch(r"[a-f0-9]{64}", data["source_sha256"]):
            raise ProposalBlocked(
                "unresolved-source", "Source must be pinned to its SHA-256 digest."
            )
        if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", data["repository"]):
            raise ProposalBlocked(
                "unresolved-source", "Select a registered repository and source path."
            )
        if not _SAFE_PATH.fullmatch(data["template_path"]):
            raise ProposalBlocked(
                "unsupported-path", "Select an allowed JSON CloudFormation path."
            )
        if not re.fullmatch(r"[A-Za-z][A-Za-z0-9]{0,254}", data["logical_id"]):
            raise ProposalBlocked(
                "unresolved-mapping", "Select the bucket's CloudFormation logical ID."
            )
        if not _BUCKET_ARN.fullmatch(data["resource_arn"]):
            raise ProposalBlocked(
                "unresolved-mapping", "Select a single S3 bucket resource ARN."
            )
        if data["access_intent"] not in {"private", "public", "unknown", "unresolved"}:
            raise ProposalBlocked(
                "unresolved-intent", "Supply the recorded bucket access intent."
            )
        resolved = dict(data)
        try:
            for key in ("finding_id", "snapshot_id", "revision_id"):
                resolved[key] = UUID(resolved[key])
        except ValueError as error:
            raise ProposalBlocked(
                "invalid-evidence", "Finding, snapshot and revision IDs must be UUIDs."
            ) from error
        return cls(**resolved)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


_DECODER = json.JSONDecoder()


def _next_token(text, start):
    while start < len(text) and text[start] in " \t\r\n":
        start += 1
    return start


def _members(text, start):
    """Read spans in a JSON object already checked by the strict parser."""
    cursor = _next_token(text, start + 1)
    positions = {}
    while text[cursor] != "}":
        key, after_key = _DECODER.raw_decode(text, cursor)
        value_start = _next_token(text, _next_token(text, after_key) + 1)
        _, value_end = _DECODER.raw_decode(text, value_start)
        positions[key] = (cursor, value_start, value_end)
        cursor = _next_token(text, value_end)
        if text[cursor] == ",":
            cursor = _next_token(text, cursor + 1)
    return positions


def property_spans(text: str, logical_id: str):
    """Find the byte-preserving edit spans in a validated JSON template."""
    _, start, _ = _members(text, _next_token(text, 0))["Resources"]
    _, bucket_start, _ = _members(text, start)[logical_id]
    _, prop_start, prop_end = _members(text, bucket_start)["Properties"]
    return prop_start, prop_end, _members(text, prop_start)


def canonical_patch(original: str, candidate: str, path: str) -> str:
    """Encode the exact source change in a portable unified diff."""
    diff = difflib.unified_diff(
        original.splitlines(keepends=True),
        candidate.splitlines(keepends=True),
        fromfile="a/" + path,
        tofile="b/" + path,
    )
    return "".join(
        line if line.endswith("\n") else line + "\n\\ No newline at end of file\n"
        for line in diff
    )


def _unique_members(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def _non_json_value(value):
    raise ValueError("non-finite JSON value")


def parse_template(data: bytes) -> tuple[str, dict]:
    """Load a bounded CloudFormation source file as data."""
    if len(data) > MAX_TEMPLATE_BYTES:
        raise ProposalBlocked(
            "source-too-large", "The template exceeds the worker's source budget."
        )
    try:
        text = data.decode("utf-8")
        value = json.loads(
            text, object_pairs_hook=_unique_members, parse_constant=_non_json_value
        )
    except (ValueError, RecursionError) as error:
        raise ProposalBlocked(
            "invalid-template",
            "Use a UTF-8 JSON CloudFormation template with unique keys.",
        ) from error
    if not isinstance(value, dict) or not isinstance(value.get("Resources"), dict):
        raise ProposalBlocked(
            "invalid-template", "The template must define a Resources object."
        )
    if any(not isinstance(resource, dict) for resource in value["Resources"].values()):
        raise ProposalBlocked(
            "invalid-template", "Each CloudFormation resource must be an object."
        )
    return text, value


def _known_private_principal(principal):
    if isinstance(principal, str):
        return bool(principal) and "*" not in principal and "?" not in principal
    if isinstance(principal, list):
        return bool(principal) and all(
            isinstance(value, str) and _known_private_principal(value)
            for value in principal
        )
    if isinstance(principal, dict):
        return (
            bool(principal)
            and set(principal) <= {"AWS", "Service", "Federated", "CanonicalUser"}
            and all(
                isinstance(value, (str, list)) and _known_private_principal(value)
                for value in principal.values()
            )
        )
    return False


def _requires_policy_review(resources, scope):
    for resource in resources.values():
        if resource.get("Type") != "AWS::S3::BucketPolicy":
            continue
        properties = resource.get("Properties")
        if not isinstance(properties, dict):
            return True
        bucket = properties.get("Bucket")
        if isinstance(bucket, str) and bucket != scope.bucket_name:
            continue
        if isinstance(bucket, dict) and set(bucket) == {"Ref"}:
            referred = bucket["Ref"]
            if (
                isinstance(referred, str)
                and referred != scope.logical_id
                and resources.get(referred, {}).get("Type") == "AWS::S3::Bucket"
            ):
                continue
        document = properties.get("PolicyDocument")
        statements = document.get("Statement") if isinstance(document, dict) else None
        if isinstance(statements, dict):
            statements = [statements]
        if not isinstance(statements, list) or not statements:
            return True
        for statement in statements:
            if not isinstance(statement, dict):
                return True
            if statement.get("Effect") == "Deny":
                continue
            if (
                statement.get("Effect") != "Allow"
                or "NotPrincipal" in statement
                or not _known_private_principal(statement.get("Principal"))
            ):
                return True
    return False


def verify_source_binding(scope: ProposalScope, source: bytes) -> tuple[str, dict]:
    """Verify source identity and the private access prerequisite."""
    if sha256(source) != scope.source_sha256:
        raise ProposalBlocked(
            "stale-source", "The source digest differs from the approved Git snapshot."
        )
    if scope.access_intent != "private":
        raise ProposalBlocked(
            "access-intent",
            "Confirm private access intent before proposing this patch.",
        )
    text, document = parse_template(source)
    resources = document["Resources"]
    bucket = resources.get(scope.logical_id, {})
    properties = bucket.get("Properties")
    if (
        bucket.get("Type") != "AWS::S3::Bucket"
        or not isinstance(properties, dict)
        or properties.get("BucketName") != scope.bucket_name
    ):
        raise ProposalBlocked(
            "unresolved-mapping",
            "The logical resource must identify the finding's physical bucket.",
        )
    if any(
        logical_id != scope.logical_id
        and resource.get("Type") == "AWS::S3::Bucket"
        and isinstance(resource.get("Properties"), dict)
        and resource["Properties"].get("BucketName") == scope.bucket_name
        for logical_id, resource in resources.items()
    ):
        raise ProposalBlocked(
            "ambiguous-mapping",
            "Multiple logical resources claim the finding's physical bucket.",
        )
    if "WebsiteConfiguration" in properties or (
        "AccessControl" in properties
        and properties["AccessControl"] not in ("Private", "BucketOwnerFullControl")
    ):
        raise ProposalBlocked(
            "access-intent", "Review the bucket access or website configuration."
        )
    if _requires_policy_review(resources, scope):
        raise ProposalBlocked(
            "policy-review",
            "Review the bucket policy's public or unresolved principals.",
        )
    if CONTROL in properties:
        control = properties[CONTROL]
        if (
            not isinstance(control, dict)
            or set(control) - set(BLOCK_FLAGS)
            or any(type(value) is not bool for value in control.values())
        ):
            raise ProposalBlocked(
                "dynamic-control",
                "Resolve the computed public access settings before editing.",
            )
        if all(control.get(flag) is True for flag in BLOCK_FLAGS):
            raise ProposalBlocked(
                "already-configured",
                "The pinned source already enables all four public access blocks.",
            )
    return text, document
