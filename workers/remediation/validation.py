"""Independently check an exact candidate against the original source."""

import json
from copy import deepcopy
from dataclasses import dataclass

from .contract import (
    BLOCK_FLAGS,
    CONTROL,
    PROFILE,
    ProposalScope,
    canonical_patch,
    parse_template,
    property_spans,
    sha256,
    verify_source_binding,
)


class CandidateRejected(ValueError):
    """A candidate or its patch differs from the approved control edit."""


@dataclass(frozen=True, slots=True)
class Verification:
    profile: str
    base_commit: str
    source_sha256: str
    candidate_sha256: str
    patch_sha256: str
    checks: tuple[str, ...]


def _verify_source_bytes(source, proposed, logical_id):
    _, _, original_spans = property_spans(source, logical_id)
    _, _, proposed_spans = property_spans(proposed, logical_id)
    _, start, end = proposed_spans[CONTROL]
    if CONTROL in original_spans:
        _, original_start, original_end = original_spans[CONTROL]
        untouched = (source[:original_start], source[original_end:])
        if (proposed[:start], proposed[end:]) != untouched:
            raise CandidateRejected("The candidate modifies unrelated source bytes.")
    else:
        if next(reversed(proposed_spans)) != CONTROL:
            raise CandidateRejected(
                "Insert the new control after the existing properties."
            )
        previous = next(reversed(original_spans))
        _, _, preceding_end = proposed_spans[previous]
        if proposed[:preceding_end] + proposed[end:] != source:
            raise CandidateRejected("The candidate modifies unrelated source bytes.")


def verify_candidate(
    scope: ProposalScope, source: bytes, candidate: bytes, *, patch: bytes
) -> Verification:
    """Require the exact authorised CloudFormation change and its matching patch."""
    source_text, original = verify_source_binding(scope, source)
    candidate_text, proposed = parse_template(candidate)
    expected = deepcopy(original)
    expected["Resources"][scope.logical_id]["Properties"][CONTROL] = {
        flag: True for flag in BLOCK_FLAGS
    }
    # Python dict equality would treat 1 and true as the same property value.
    if json.dumps(proposed, sort_keys=True) != json.dumps(expected, sort_keys=True):
        raise CandidateRejected(
            "The candidate differs from the exact authorized change."
        )
    _verify_source_bytes(source_text, candidate_text, scope.logical_id)
    if (
        patch
        != canonical_patch(source_text, candidate_text, scope.template_path).encode()
    ):
        raise CandidateRejected("The patch differs from the verified source edit.")
    return Verification(
        profile=PROFILE,
        base_commit=scope.base_commit,
        source_sha256=scope.source_sha256,
        candidate_sha256=sha256(candidate),
        patch_sha256=sha256(patch),
        checks=(
            "source-digest",
            "private-access-intent",
            "exact-json-change",
            "unrelated-source-bytes-preserved",
            "preserved-access-policy",
            "patch-digest",
        ),
    )
