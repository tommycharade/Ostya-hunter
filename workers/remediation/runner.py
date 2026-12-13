"""File-only editing and verification entry points for isolated workers."""

import argparse
import json
from dataclasses import asdict
from pathlib import Path

from .contract import MAX_TEMPLATE_BYTES, ProposalBlocked, ProposalScope, sha256
from .patch import propose_patch
from .validation import CandidateRejected, verify_candidate

_MAX_SCOPE_BYTES = 8 * 1024
_MAX_PATCH_BYTES = 128 * 1024


def _read(path: Path, limit: int) -> bytes:
    with path.open("rb") as source:
        contents = source.read(limit + 1)
    if len(contents) > limit:
        raise ProposalBlocked(
            "artifact-too-large", "The supplied input exceeds its byte budget."
        )
    return contents


def _emit(fields, output=None):
    payload = json.dumps(fields, indent=2) + "\n"
    if output is None:
        print(payload, end="")
    else:
        with output.open("x", encoding="utf-8") as handle:
            handle.write(payload)


def _propose(scope, source, out):
    result = propose_patch(scope, source)
    patch = result.patch.encode("utf-8")
    if len(result.candidate) > MAX_TEMPLATE_BYTES or len(patch) > _MAX_PATCH_BYTES:
        raise ProposalBlocked(
            "candidate-too-large", "The proposed edit exceeds its byte budget."
        )
    out.mkdir()
    with (out / "candidate.json").open("xb") as handle:
        handle.write(result.candidate)
    with (out / "proposal.patch").open("xb") as handle:
        handle.write(patch)
    descriptor = asdict(result)
    del descriptor["candidate"]
    del descriptor["patch"]
    manifest = {
        "state": "candidate",
        **descriptor,
        "patch_sha256": sha256(patch),
        "rollback_notes": "Review the reverse patch against the deployed revision before an approved rollback.",
    }
    _emit(manifest, out / "proposal.json")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    propose = actions.add_parser("propose")
    verify = actions.add_parser("verify")
    for action in (propose, verify):
        action.add_argument("--scope", required=True, type=Path)
        action.add_argument("--source", required=True, type=Path)
    propose.add_argument("--out", required=True, type=Path)
    verify.add_argument("--candidate", required=True, type=Path)
    verify.add_argument("--patch", required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        scope = ProposalScope.from_json(_read(args.scope, _MAX_SCOPE_BYTES))
        source = _read(args.source, MAX_TEMPLATE_BYTES)
        if args.action == "propose":
            _propose(scope, source, args.out)
        else:
            candidate = _read(args.candidate, MAX_TEMPLATE_BYTES)
            patch = _read(args.patch, _MAX_PATCH_BYTES)
            verified = verify_candidate(scope, source, candidate, patch=patch)
            _emit({"state": "verified", **asdict(verified)})
    except ProposalBlocked as error:
        _emit({"state": "needs_input", "reason": error.code, "detail": str(error)})
        return 2
    except CandidateRejected as error:
        _emit(
            {"state": "rejected", "reason": "verification-failed", "detail": str(error)}
        )
        return 3
    except FileExistsError:
        _emit({"state": "failed", "reason": "output-exists"})
        return 1
    except OSError:
        _emit({"state": "failed", "reason": "artifact-io"})
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
