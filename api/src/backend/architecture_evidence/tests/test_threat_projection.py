import pytest
from architecture_evidence.threat_projection import (
    ProjectionError,
    freeze_threat_input,
    normalise_assessment,
)


def projection_fixture(confirmations=()):
    graph = {
        "cloud": "aws",
        "accountId": "123456789012",
        "resources": [
            {
                "id": "front",
                "state": "observed",
                "details": {"notes": "Secrets: do-not-transmit"},
                "source": {
                    "service": "apigateway",
                    "kind": "rest-api",
                    "accountId": "123456789012",
                    "nativeId": "private-user-label",
                    "region": "eu-west-2",
                    "evidence": ["api-proof"],
                },
            },
            {
                "id": "store",
                "state": "proposed",
                "source": {
                    "service": "s3",
                    "kind": "bucket",
                    "nativeId": "private-bucket",
                },
            },
        ],
        "relationships": [
            {
                "id": "link",
                "state": "observed",
                "source": {
                    "source": "front",
                    "target": "store",
                    "kind": "request",
                    "qualifier": "/private/orders",
                    "settings": {"method": "POST", "path": "/secret"},
                    "evidence": ["path-proof"],
                },
            }
        ],
        "questions": [],
        "confirmations": list(confirmations),
    }
    return freeze_threat_input(
        {"graph": graph, "goal": "user project secret"},
        {
            "assessments": [
                {
                    "findingId": "finding-1",
                    "resourceId": "front",
                    "title": "private resource label",
                    "status": "FAIL",
                    "severity": "high",
                }
            ]
        },
        scan_current=True,
    )


def sample_candidate():
    return {
        "summary": "Check the entry point authentication.",
        "threats": [
            {
                "category": "spoofing",
                "pattern": "identity",
                "target": "n1",
                "title": "Verify identity for protected operations",
                "scenario": "An unauthenticated caller could reach protected functionality.",
                "severity": "high",
                "confidence": "medium",
                "evidence": ["f1"],
                "mitigation": "Require and verify an authenticated identity.",
            }
        ],
        "questions": [{"target": "n2", "question": "What classification applies?"}],
    }


def test_projection_uses_only_structured_facts_and_aliases():
    projection, refs = projection_fixture()
    serialised = str(projection)
    for raw in ("123456789012", "private", "Secrets", "/secret", "finding-1", "front"):
        assert raw not in serialised
    assert projection["flows"] == [
        {
            "id": "e1",
            "source": "n1",
            "target": "n2",
            "kind": "request",
            "state": "observed",
            "method": "POST",
        }
    ]
    assert refs["n1"]["id"] == "front"
    assert refs["f1"]["id"] == "finding-1"


def test_assessment_requires_grounded_references_and_stable_identity():
    projection, refs = projection_fixture()
    candidate = sample_candidate()
    first = normalise_assessment(candidate, refs, projection["gaps"])
    candidate["threats"][0]["title"] = "Check authentication"
    second = normalise_assessment(candidate, refs, projection["gaps"])
    assert first["threats"][0]["fingerprint"] == second["threats"][0]["fingerprint"]
    assert first["threats"][0]["evidence"][0]["id"] == "finding-1"
    assert first["coverage"] == "partial"
    candidate["threats"][0]["evidence"] = ["n2"]
    with pytest.raises(ProjectionError):
        normalise_assessment(candidate, refs, projection["gaps"])


def test_projection_refuses_unsupported_cloud():
    with pytest.raises(ProjectionError):
        freeze_threat_input({"graph": {"cloud": "azure"}}, None, scan_current=False)


def test_projection_preserves_route_confirmation_without_promoting_it_to_evidence():
    baseline, _ = projection_fixture()
    declared = {
        "resourceId": "front",
        "behavior": "POST /secret is intentionally public. This source contains private notes.",
        "authorId": "author-with-sensitive-label",
    }
    unrelated = {
        "resourceId": "store",
        "behavior": "POST /secret is intentionally private.",
    }
    projection, refs = projection_fixture([declared, unrelated])
    assert projection["flows"] == [
        {**baseline["flows"][0], "declaredExposure": "public"}
    ]
    assert projection["observations"] == baseline["observations"]
    assert projection["gaps"] == baseline["gaps"]
    assert "reachability-unverified" in projection["gaps"]
    assert "authentication-unverified" in projection["gaps"]
    assert "/secret" not in str(projection)
    assert "sensitive-label" not in str(projection)
    assert "private notes" not in str(projection)
    assert refs["e1"]["id"] == "link"
    changed = {**declared, "behavior": "POST /secret is now intentionally private."}
    updated, _ = projection_fixture([declared, changed])
    assert updated["flows"][0]["declaredExposure"] == "private"
    assert baseline["flows"][0].get("declaredExposure") is None
