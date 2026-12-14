"""Load the immutable release test record. No customer or collector input is accepted."""

import hashlib
import json
from functools import lru_cache
from pathlib import Path

from .catalog import OPERATIONS, REVISION, expected

ROOT = Path(__file__).resolve().parent
EVIDENCE = ROOT / "release-qualification.json"


def digest(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


@lru_cache(maxsize=1)
def implementation():
    # The same artifact must travel with every API and worker image.
    return digest(
        {
            p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(ROOT.glob("*.py"))
        }
    )


def validate(document):
    if not isinstance(document, dict):
        raise ValueError("Invalid qualification")
    body = dict(document)
    checksum = body.pop("digest", None)
    if (
        checksum != digest(body)
        or body.get("format") != 1
        or body.get("register") != REVISION
        or body.get("implementation") != implementation()
    ):
        raise ValueError("Stale qualification")
    regions = body["regions"]
    if (
        not isinstance(regions, list)
        or not regions
        or len(set(regions)) != len(regions)
        or not all(isinstance(r, str) for r in regions)
    ):
        raise ValueError("Invalid qualification scope")
    required = {(region, name) for region in regions for name in expected(region)}
    confirmed = set()
    for region, name, version, outcome in body["results"]:
        pair = (region, name)
        if pair not in required or pair in confirmed:
            raise ValueError("Unexpected qualification")
        spec = OPERATIONS[name]
        valid = {"activity": {"ACTIVITY"}, "check": {"PASS", "FAIL"}}.get(
            spec["decision"], set()
        )
        if version != spec["version"] or outcome not in valid:
            raise ValueError("Unverified outcome")
        confirmed.add(pair)
    if required != confirmed:
        raise ValueError("Incomplete qualification")
    return frozenset(confirmed)


@lru_cache(maxsize=1)
def release():
    try:
        document = json.loads(EVIDENCE.read_text(encoding="utf-8"))
        return validate(document), document["digest"]
    except (ValueError, TypeError, KeyError, OSError, RecursionError):
        return frozenset(), None
