"""Exercise a deployed worker using synthetic evidence from an authorised pilot host."""

from datetime import UTC, datetime, timedelta
from time import monotonic, sleep
from types import SimpleNamespace
from uuid import uuid4

from architecture_evidence.contract import content_digest
from architecture_evidence.threat_projection import freeze_threat_input, normalise_assessment
from architecture_evidence.threat_storage import ThreatStorage
from botocore.exceptions import ClientError


def fixture():
    graph = {
        "cloud": "aws",
        "resources": [
            {
                "id": "api",
                "state": "observed",
                "source": {"service": "apigateway", "kind": "rest-api"},
            },
            {
                "id": "store",
                "state": "observed",
                "source": {"service": "s3", "kind": "bucket"},
            },
        ],
        "relationships": [
            {
                "id": "write",
                "state": "observed",
                "source": {
                    "source": "api", "target": "store", "kind": "request",
                    "settings": {"method": "POST", "path": "/synthetic/orders"},
                },
            },
        ],
    }
    return freeze_threat_input(
        {"graph": graph},
        {"assessments": [{"resourceId": "store", "findingId": "synthetic-failure",
                          "severity": "high", "status": "FAIL"}],
         "assessmentCoverage": "mapped"},
        scan_current=True,
        finding_checks={"synthetic-failure": "s3_bucket_public_access"},
    )


def attempt(projection):
    return SimpleNamespace(
        tenant_id=uuid4(), pk=uuid4(), attempt_id=uuid4(), projection=projection,
        input_digest=content_digest(projection), deadline_at=datetime.now(UTC) + timedelta(minutes=4),
    )


def wait_for(storage, job, marker, budget=140):
    deadline = monotonic() + budget
    while monotonic() < deadline:
        item = storage.read(job, marker)
        if item is not None:
            return item
        sleep(3)
    raise RuntimeError(f"Worker did not write {marker} before the pilot deadline.")


def main():
    storage = ThreatStorage()
    projection, refs = fixture()
    review = attempt(projection)
    timer = monotonic()
    storage.dispatch(review)
    storage.dispatch(review)
    candidate = wait_for(storage, review, "candidate")
    if "failure" in candidate:
        raise RuntimeError(f"Hosted worker reported {candidate['failure']}.")
    assert candidate["inputDigest"] == review.input_digest
    assert candidate["provenance"]["route"] == "us-east-1/bedrock-mantle/openai.gpt-6-luna"
    assessment = normalise_assessment(candidate["assessment"], refs, projection["gaps"])
    assert any(
        {"kind": "finding", "id": "synthetic-failure"} in item["evidence"]
        for item in assessment["threats"]
    ), "The model did not cite the scoped synthetic evidence."
    version = storage.put(review, "report", assessment)
    persisted = storage.read(review, "report", version=version)
    assert persisted == assessment
    print(f"Hosted review passed. {len(assessment['threats'])} observations, coverage {assessment['coverage']}.")
    print(f"Observed elapsed {monotonic() - timer:.1f}s. Usage: {candidate['provenance']['usage']}")

    stopped = attempt(projection)
    storage.put(stopped, "control", {"cancelled": True})
    storage.dispatch(stopped)
    candidate = wait_for(storage, stopped, "candidate")
    assert candidate.get("failure") == "cancelled"
    assert storage.read(stopped, "report") is None
    print("Worker observed cancellation and published no review.")

    claim_key = f"{storage.prefix(review)}/claim.json"
    claim_version = storage.s3.head_object(Bucket=storage.bucket, Key=claim_key)["VersionId"]
    print(f"Claim audit {claim_key} {claim_version}")

    try:
        storage.s3.put_object(Bucket=storage.bucket, Key="packages/controller-denial", Body=b"")
    except ClientError as error:
        assert error.response["Error"]["Code"] == "AccessDenied"
        print("Controller was denied access to the worker package prefix.")
    else:
        raise RuntimeError("The controller can alter deployed worker packages.")


if __name__ == "__main__":
    main()
