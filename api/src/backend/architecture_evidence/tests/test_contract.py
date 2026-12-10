import json
from copy import deepcopy
from pathlib import Path

import pytest
from architecture_evidence.contract import (
    EvidenceContractError,
    content_digest,
    relationship_id,
    resource_id,
    validate_snapshot,
)


def sample():
    return json.loads((Path(__file__).parents[1] / "sample-v1.json").read_text())


def test_accepts_a_scoped_graph_with_distinct_parallel_routes():
    snapshot = sample()
    validate_snapshot(snapshot)
    assert snapshot["relationships"][0]["id"] != snapshot["relationships"][1]["id"]
    assert {read["status"] for read in snapshot["coverage"]} == {
        "collected",
        "empty",
        "unsupported",
        "denied",
        "failed",
        "skipped",
    }


@pytest.mark.parametrize(
    ("field", "changes"),
    [
        ("resources", {"accountId": "000000000001"}),
        ("resources", {"evidence": ["missing"]}),
        ("resources", {"tags": {"example": "unapproved"}}),
        ("relationships", {"target": "missing"}),
        ("relationships", {"id": "route-queue-primary"}),
        ("coverage", {"status": "empty", "count": 1}),
        ("evidence", {"readId": "bus-empty"}),
    ],
)
def test_rejects_invalid_scope_references_and_unapproved_fields(field, changes):
    snapshot = sample()
    snapshot[field][-1 if field in {"relationships", "coverage"} else 0].update(changes)
    with pytest.raises(EvidenceContractError):
        validate_snapshot(snapshot)


def test_digest_ignores_json_key_order_and_records_content_changes():
    snapshot = sample()
    unordered = dict(reversed(list(snapshot.items())))
    updated = deepcopy(snapshot)
    updated["relationships"][0]["qualifier"] = "rule/renamed"
    assert content_digest(snapshot) == content_digest(unordered)
    assert content_digest(snapshot) != content_digest(updated)


def test_identity_depends_on_native_scope_and_route_qualifier():
    args = ("aws", "000000000000", "eu-west-2", "sqs", "queue", "work-items")
    assert resource_id(*args) == resource_id(*args)
    assert resource_id(*args) != resource_id(args[0], "000000000001", *args[2:])
    assert relationship_id("events", "queue", "event", "primary") != relationship_id(
        "events", "queue", "event", "backup"
    )
