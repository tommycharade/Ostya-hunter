"""Run a bounded editor or verifier with scoped HTTPS artifact grants."""

import json
import os
import re
import sys
from dataclasses import asdict
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import UUID

from .contract import MAX_TEMPLATE_BYTES, ProposalBlocked, ProposalScope, sha256
from .patch import propose_patch
from .validation import CandidateRejected, verify_candidate

_LIMITS = {"manifest": 24 * 1024, "result": 384 * 1024}
_IDENTITY = ("tenant_id", "job_id", "attempt_id")
_PHASES = ("editor", "validator")


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


_HTTP = build_opener(_NoRedirect(), ProxyHandler({}))


def validate_grant(url: str, bucket: str, region: str, key: str, *, read: bool) -> str:
    """Keep each task grant bound to its intended HTTPS S3 object."""
    parsed = urlsplit(url)
    query = parse_qs(parsed.query)
    if (
        parsed.scheme != "https"
        or parsed.netloc != f"{bucket}.s3.{region}.amazonaws.com"
        or unquote(parsed.path) != "/" + key
        or parsed.fragment
        or len(query.get("X-Amz-Signature", [])) != 1
        or (len(query.get("versionId", [])) != 1 if read else "versionId" in query)
    ):
        raise ValueError("Unexpected artifact grant")
    return url


def _read(url, limit):
    request = Request(url, method="GET")
    with _HTTP.open(request, timeout=20) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError("Artifact exceeds its byte budget")
    return data


def _write(url, result):
    body = json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8")
    if len(body) > _LIMITS["result"]:
        raise ValueError("Result exceeds its byte budget")
    request = Request(url, data=body, method="PUT", headers={"If-None-Match": "*"})
    with _HTTP.open(request, timeout=25) as response:
        if response.status != 200:
            raise ValueError("Artifact upload failed")


def _editor(scope, source):
    candidate = propose_patch(scope, source)
    descriptor = asdict(candidate)
    del descriptor["candidate"]
    del descriptor["patch"]
    return {
        "state": "candidate",
        "candidate": candidate.candidate.decode("utf-8"),
        "patch": candidate.patch,
        "patch_sha256": sha256(candidate.patch.encode("utf-8")),
        "proposal": descriptor,
    }


def _validator(scope, source, candidate, identity):
    if any(candidate.get(key) != value for key, value in identity.items()):
        raise CandidateRejected("The editor artifact belongs to another attempt.")
    if candidate.get("phase") != "editor" or candidate.get("state") != "candidate":
        raise CandidateRejected("The editor artifact is unavailable.")
    candidate_bytes = candidate["candidate"].encode("utf-8")
    patch = candidate["patch"].encode("utf-8")
    verified = verify_candidate(scope, source, candidate_bytes, patch=patch)
    return {"state": "verified", "verification": asdict(verified)}


def run_hosted(phase, envelope_url, bucket, region):
    if phase not in _PHASES:
        raise ValueError("Unexpected task phase")
    key = unquote(urlsplit(envelope_url).path).lstrip("/")
    match = re.fullmatch(
        rf"remediation/([a-f0-9-]{{36}})/([a-f0-9-]{{36}})/([a-f0-9-]{{36}})/{phase}-manifest.json",
        key,
    )
    if match is None:
        raise ValueError("Unexpected manifest key")
    identity = dict(
        zip(_IDENTITY, (str(UUID(value)) for value in match.groups()), strict=True)
    )
    validate_grant(envelope_url, bucket, region, key, read=True)
    manifest = json.loads(_read(envelope_url, _LIMITS["manifest"]))
    if (
        manifest["schema"] != 1
        or manifest["phase"] != phase
        or any(manifest.get(name) != value for name, value in identity.items())
    ):
        raise ValueError("Unexpected manifest identity")
    prefix = key.rsplit("/", 1)[0]
    source_url = validate_grant(
        manifest["source_url"], bucket, region, prefix + "/source.json", read=True
    )
    destination = "candidate.json" if phase == "editor" else "verification.json"
    output_url = validate_grant(
        manifest["output_url"], bucket, region, prefix + "/" + destination, read=False
    )
    scope = ProposalScope.from_manifest(manifest["scope"])
    source = _read(source_url, MAX_TEMPLATE_BYTES)
    try:
        if phase == "editor":
            output = _editor(scope, source)
        else:
            candidate_url = validate_grant(
                manifest["candidate_url"],
                bucket,
                region,
                prefix + "/candidate.json",
                read=True,
            )
            output = _validator(
                scope,
                source,
                json.loads(_read(candidate_url, _LIMITS["result"])),
                identity,
            )
    except ProposalBlocked as error:
        output = {"state": "needs_input", "reason": error.code}
    except CandidateRejected:
        output = {"state": "rejected", "reason": "verification-failed"}
    _write(output_url, {"schema": 1, "phase": phase, **identity, **output})
    print(f"{phase} completed for job {identity['job_id']}")


def main():
    try:
        run_hosted(
            sys.argv[1],
            os.environ["OSTYA_REMEDIATION_MANIFEST"],
            os.environ["OSTYA_REMEDIATION_BUCKET"],
            os.environ["OSTYA_REMEDIATION_REGION"],
        )
    except (
        ValueError,
        OSError,
        IndexError,
        KeyError,
        AttributeError,
        TypeError,
    ) as error:
        # Network exceptions can contain signed artifact URLs.
        print(f"Remediation task failed ({type(error).__name__})", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
