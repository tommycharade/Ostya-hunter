"""Build a targeted CloudFormation change. Validation runs separately."""

import json
from dataclasses import dataclass

from .contract import (
    BLOCK_FLAGS,
    CONTROL,
    PROFILE,
    ProposalScope,
    canonical_patch,
    property_spans,
    sha256,
    verify_source_binding,
)


@dataclass(frozen=True, slots=True)
class Candidate:
    candidate: bytes
    patch: str
    candidate_sha256: str
    finding_id: str
    snapshot_id: str
    revision_id: str
    repository: str
    base_commit: str
    template_path: str
    logical_id: str
    source_sha256: str
    rationale: str
    verification_profile: str
    verification_check: str


def _indent_at(text, index):
    line_start = text.rfind("\n", 0, index) + 1
    prefix = text[line_start:index]
    return prefix if not prefix.strip() else ""


def _format_flags(indent, newline, multiline):
    values = dict.fromkeys(BLOCK_FLAGS, True)
    if not multiline:
        return json.dumps(values, separators=(", ", ": "))
    # The enclosing property keeps the source alignment.
    lines = json.dumps(values, indent=2).split("\n")
    return newline.join([lines[0], *(indent + line for line in lines[1:])])


def _set_flag_block(text, scope):
    prop_start, prop_end, properties = property_spans(text, scope.logical_id)
    newline = "\r\n" if "\r\n" in text else "\n"
    if CONTROL in properties:
        key, start, end = properties[CONTROL]
        value = _format_flags(_indent_at(text, key), newline, "\n" in text[start:end])
        return text[:start] + value + text[end:]

    last_key, _, end = next(reversed(properties.values()))
    indent = _indent_at(text, last_key)
    multiline = "\n" in text[prop_start:prop_end] and bool(indent)
    delimiter = newline + indent if multiline else " "
    value = _format_flags(indent, newline, multiline)
    return (
        text[:end] + "," + delimiter + json.dumps(CONTROL) + ": " + value + text[end:]
    )


def propose_patch(scope: ProposalScope, source: bytes) -> Candidate:
    """Propose enabling S3 Block Public Access on one evidenced private bucket."""
    text, _ = verify_source_binding(scope, source)
    candidate = _set_flag_block(text, scope)
    content = candidate.encode("utf-8")
    return Candidate(
        candidate=content,
        patch=canonical_patch(text, candidate, scope.template_path),
        candidate_sha256=sha256(content),
        finding_id=str(scope.finding_id),
        snapshot_id=str(scope.snapshot_id),
        revision_id=str(scope.revision_id),
        repository=scope.repository,
        base_commit=scope.base_commit,
        template_path=scope.template_path,
        logical_id=scope.logical_id,
        source_sha256=scope.source_sha256,
        rationale="Enable the four bucket-level public access blocks and preserve the existing private access path.",
        verification_profile=PROFILE,
        verification_check=scope.check_id,
    )
