# ruff: noqa: F811
import json
from uuid import uuid4

import pytest
from api.tests.test_discovery import (
    approved as approved,
)
from api.tests.test_discovery import (
    attempt_for,
    complete,
    post,
    row,
)
from api.tests.test_discovery import (
    discovery_admin as discovery_admin,
)
from django.urls import reverse

pytestmark = pytest.mark.django_db
ATTRS = {
    "name": "Payroll code",
    "classification": "Confidential",
    "enabled": True,
    "definition": {
        "kind": "pattern",
        "value": "EMP-",
        "width": 8,
        "alphabet": "digits",
    },
}
SAMPLES = ["EMP-12345678", "EMP-x"]


def call(client, action, **attrs):
    return client.post(
        reverse("discovery-list") + "/" + action,
        json.dumps({"data": {"type": "discovery-sources", "attributes": attrs}}),
        content_type="application/vnd.api+json",
    )


def test_detector_lifecycle(approved, authenticated_client):
    from api.models import DiscoveryDetector

    source, policy = approved
    c = authenticated_client
    test = call(c, "test-detector", definition=ATTRS["definition"], samples=SAMPLES)
    assert test.status_code == 200, test.content
    assert test.json()["data"]["attributes"]["counts"] == [1, 0]
    assert b"EMP-" not in test.content
    saved = call(c, "publish-detector", **ATTRS, confirm=True, samples=SAMPLES)
    assert saved.status_code == 201, saved.content
    ref = saved.json()["data"]["id"]
    item = DiscoveryDetector.objects.get(pk=ref)
    assert b"EMP-" not in bytes(item.sealed)
    args = {
        "key": str(uuid4()),
        "units": 10,
        "bytes": 4096,
        "hours": 1,
        "seconds": 180,
        "mode": "full",
        "rule": "prohibit",
        "frequency": 0,
    }
    submit = f"{source.pk}/run"
    assert call(c, submit, **args, detectors=[str(uuid4())]).status_code == 400
    assert call(c, submit, **args, detectors=[ref, ref]).status_code == 400
    result = call(c, submit, **args, detectors=[ref])
    assert result.status_code == 202, result.content
    assert b"EMP-" not in result.content
    assert call(c, submit, **args).status_code == 400
    run = source.runs.get()
    assert run.policy.settings["detectors"] == [ref]
    assert "EMP-" not in json.dumps(run.policy.settings)
    changed = {
        **ATTRS,
        "previous": ref,
        "definition": {"kind": "exact", "value": "ORBIT"},
        "samples": ["ORBIT", "NONE"],
        "confirm": True,
    }
    assert call(c, "publish-detector", **changed).status_code == 201
    assert call(c, "publish-detector", **changed).status_code == 400
    assert call(c, submit, **args, detectors=[ref]).status_code == 202
    assert source.runs.get().pk == run.pk
    run.delete()
    fresh = dict(args, key=str(uuid4()))
    assert call(c, submit, **fresh, detectors=[ref]).status_code == 400
    attempt = attempt_for(source, run.policy)
    with pytest.raises(ValueError):
        post(attempt, "claim")
    claim = post(attempt, "claim", engine="rules-v1")
    assert claim["custom"][0]["definition"] == ATTRS["definition"]
    unit = row(match=True)
    entity = claim["custom"][0]["entity"]
    unit["hits"][0]["entity"] = "CUSTOM_" + uuid4().hex
    with pytest.raises(ValueError):
        post(attempt, "unit", unit=unit)
    unit["hits"][0]["entity"] = entity
    post(attempt, "unit", unit=unit)
    finished = complete(attempt)
    assert finished.summary["matches"] == {entity: 1}
    assert finished.policy.issues.get().entity == entity


def test_detector_validation(discovery_admin, authenticated_client):
    c = authenticated_client
    for bad in [
        {"kind": "regex", "value": "(a+)+"},
        {"kind": "exact", "value": "abc", "code": "unsafe"},
    ]:
        assert (
            call(c, "test-detector", definition=bad, samples=SAMPLES).status_code == 400
        )
    for params in [
        {"confirm": False},
        {"previous": str(uuid4())},
        {"samples": ["EMP-11111111"]},
    ]:
        assert (
            call(
                c,
                "publish-detector",
                **{**ATTRS, "confirm": True, "samples": SAMPLES, **params},
            ).status_code
            == 400
        )


def test_isolation_retirement_and_definition_privacy(
    approved, authenticated_client, tenants_fixture
):
    from api.db_utils import rls_transaction
    from api.models import AgentPolicy, DiscoveryDetector
    from data_discovery.detectors import library, selected
    from django.db import ProgrammingError, connection, transaction
    from rest_framework.exceptions import ValidationError

    source, _ = approved
    c = authenticated_client
    payload = dict(**ATTRS, confirm=True, samples=SAMPLES)
    created = call(c, "publish-detector", **payload)
    assert created.status_code == 201
    ref = created.json()["data"]["id"]
    tenant = source.tenant_id
    foreign = tenants_fixture[1].pk
    path = reverse("discovery-list") + "/detectors"
    response = c.get(path)
    assert "no-store" in response["Cache-Control"]
    assert response.json()["data"][0]["attributes"]["definition"] == ATTRS["definition"]
    assert library(foreign, True) == []
    with pytest.raises(ValidationError):
        selected(foreign, [ref], latest=True)
    disabled = call(
        c, "publish-detector", **{**payload, "previous": ref, "enabled": False}
    )
    assert disabled.status_code == 201
    assert library(tenant, False) == []
    with pytest.raises(ValidationError):
        selected(tenant, [ref], latest=False)
    restored = call(
        c, "publish-detector", **payload, previous=disabled.json()["data"]["id"]
    )
    assert restored.status_code == 201
    assert restored.json()["data"]["attributes"]["revision"] == 3
    policy = AgentPolicy.objects.get(tenant_id=tenant)
    policy.discovery["configure"] = []
    policy.save()
    listing = c.get(path)
    assert listing.status_code == 200 and b"EMP-" not in listing.content
    assert len(listing.json()["data"]) == 1
    assert call(c, "publish-detector", **payload).status_code == 403
    assert (
        call(
            c, "test-detector", definition=ATTRS["definition"], samples=SAMPLES
        ).status_code
        == 403
    )
    with connection.cursor() as cursor:
        cursor.execute("SET LOCAL ROLE test")
    with rls_transaction(str(tenant)):
        assert DiscoveryDetector.objects.filter(pk=ref).exists()
        with (
            pytest.raises(ProgrammingError, match="permission denied"),
            transaction.atomic(),
        ):
            DiscoveryDetector.objects.filter(pk=ref).update(name="mutated")
        assert DiscoveryDetector.objects.get(pk=ref).name == ATTRS["name"]
    with rls_transaction(str(foreign)):
        assert not DiscoveryDetector.objects.filter(pk=ref).exists()


@pytest.mark.parametrize(
    ("description", "expected"),
    [
        (
            "Find employee IDs starting with EMP- followed by eight digits",
            ATTRS["definition"],
        ),
        (
            "Customer IDs must start with CUST- followed by six alphanumeric characters",
            {
                "kind": "pattern",
                "value": "CUST-",
                "width": 6,
                "alphabet": "alphanumeric",
            },
        ),
        (
            'Find customer numbers with prefix "CUST-" and 6 letters',
            {"kind": "pattern", "value": "CUST-", "width": 6, "alphabet": "letters"},
        ),
        (
            'Find codes starting with "C-" followed by 10 alphanumeric characters',
            {"kind": "pattern", "value": "C-", "width": 10, "alphabet": "alphanumeric"},
        ),
        (
            'Find 10 digit numbers near "account"',
            {
                "kind": "pattern",
                "value": "",
                "width": 10,
                "alphabet": "digits",
                "context": ["account"],
            },
        ),
        (
            "Find account numbers with 12 digits and a Luhn check",
            {
                "kind": "pattern",
                "value": "",
                "width": 12,
                "alphabet": "digits",
                "checksum": True,
            },
        ),
        (
            'Find invoices starting with INV- and 6 digits except "INV-000000"',
            {
                "kind": "pattern",
                "value": "INV-",
                "width": 6,
                "alphabet": "digits",
                "exclude": ["INV-000000"],
            },
        ),
        (
            "Find the exact phrase “Project Orchid”",
            {"kind": "exact", "value": "Project Orchid"},
        ),
        (
            'Find any of "Orchid", "Marigold" or "Cedar"',
            {"kind": "dictionary", "value": "Orchid\nMarigold\nCedar"},
        ),
        ('Match words starting with "REF-"', {"kind": "prefix", "value": "REF-"}),
        (
            'Find addresses ending with "@example.test"',
            {"kind": "suffix", "value": "@example.test"},
        ),
    ],
)
def test_local_detector_drafts(description, expected):
    from data_discovery.detectors import test_rule
    from data_discovery.rule_drafts import suggest

    draft = suggest(description)
    assert draft["definition"] == expected
    assert test_rule(**draft)["counts"] == [1, 0]


@pytest.mark.parametrize(
    "description",
    [
        "Find 8 digits in the billing column",
        "match myslot300 digits",
        'Look for numbers with 10 digits followed by "END"',
        "Find private information",
        "Find accounts",
        'Use regex "(a+)+"',
        'Find "C-" followed by 70 digits',
        "Find identifiers containing between 6 and 9 digits",
        "Find 6 digits or 8 letters",
        'Find codes starting with "AA-" or "YY-"',
        'Find codes starting with "AA-" and ending in "YY"',
        "Find numbers without a prefix followed by 8 digits",
        "Find 8 digits except unsupported",
        'Find 6 digits near "a,b"',
        'Find "AB-" followed by 8 letters with a Luhn checksum',
        "Find six to eight digits",
        "Find twenty five digits",
        "Find eight digits and letters",
        'Find "XY-" followed by eight digits followed by letters',
        "Find 8 letters and numbers",
        "Find 8 digits with a checksum",
        "Find 8 digits and 2 letters",
        'Find "AB-" followed by 8 digits only if the account is open',
        'Find "incomplete',
        'Use only uppercase letters after "ORD-"',
    ],
)
def test_drafts_refuse_ambiguous_or_unsupported_inputs(description):
    from data_discovery.rule_drafts import suggest

    with pytest.raises(ValueError):
        suggest(description)


def test_draft_and_preview_are_private_and_read_only(approved, authenticated_client):
    from api.models import AgentPolicy, DiscoveryDetector

    source, _ = approved
    c = authenticated_client
    prompt = 'Find payroll codes starting with "EMP-" followed by eight digits'
    response = call(c, "draft-detector", description=prompt)
    assert response.status_code == 200, response.content
    assert (
        "no-store" in response["Cache-Control"]
        and prompt.encode() not in response.content
    )
    data = response.json()["data"]
    assert (
        data["id"] == str(source.tenant_id)
        and data["type"] == "discovery-detector-drafts"
    )
    assert data["attributes"]["definition"] == ATTRS["definition"]
    assert not DiscoveryDetector.objects.exists()
    preview = call(
        c,
        "test-detector",
        definition=ATTRS["definition"],
        samples=["✨ EMP-12345678, EMP-00000001", "EMP-123"],
    )
    assert preview.json()["data"]["attributes"] == {
        "counts": [2, 0],
        "spans": [[[2, 14], [16, 28]], []],
    }
    assert b"EMP-" not in preview.content and "no-store" in preview["Cache-Control"]
    assert call(c, "draft-detector", description="X" * 361).status_code == 400
    assert (
        call(c, "draft-detector", description=prompt, confirm=True).status_code == 400
    )
    assert call(c, "draft-detector", description="Find a secret").status_code == 400
    policy = AgentPolicy.objects.get(tenant_id=source.tenant_id)
    policy.discovery["configure"] = []
    policy.save()
    assert call(c, "draft-detector", description=prompt).status_code == 403
    assert not DiscoveryDetector.objects.exists()
