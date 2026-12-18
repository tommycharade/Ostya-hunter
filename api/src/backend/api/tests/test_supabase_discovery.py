import hashlib
import hmac
import json
import time
from uuid import uuid4

import pytest
from api.models import DiscoverySource
from api.tests.test_discovery import grant_admin
from django.urls import reverse


@pytest.mark.django_db
def test_supabase_discovery(
    authenticated_client, resources_fixture, tenants_fixture, tmp_path, monkeypatch
):
    from data_discovery.service import PROFILE

    client = authenticated_client
    grant_admin(tenants_fixture[0])
    asset = resources_fixture[0]
    asset.provider.connected = True
    asset.provider.provider = "vercel"
    asset.provider.uid = "team_" + "a" * 24
    asset.provider.save()
    asset.name = "Checkout"
    asset.service = "project"
    asset.save()
    uid = str(uuid4())
    secret = uuid4().hex
    target = {
        "project": "abcdefghijklmnopqrst",
        "schema": "shop",
        "table": "order_notes",
        "columns": ["note"],
    }
    cfg = {
        "kind": "supabase",
        "tenant": str(asset.tenant_id),
        "resource": str(asset.id),
        "worker_key": secret,
        **target,
    }
    f = tmp_path / "manifest.json"
    f.write_text(json.dumps({uid: cfg}))
    monkeypatch.setenv("DISCOVERY_BINDINGS_FILE", str(f))
    path = reverse("discovery-list")

    def post(url, attrs):
        return client.post(
            url,
            json.dumps({"data": {"type": "discovery-sources", "attributes": attrs}}),
            content_type="application/vnd.api+json",
        )

    assert post(path, {"binding": str(uuid4())}).status_code == 404
    f.write_text(json.dumps({uid: {**cfg, "tenant": str(tenants_fixture[1].id)}}))
    assert post(path, {"binding": uid, "kind": "supabase"}).status_code == 404
    f.write_text(json.dumps({uid: cfg}))
    response = post(path, {"binding": uid, "kind": "supabase"})
    assert response.status_code == 201, response.content
    assert secret not in response.content.decode()
    source = DiscoverySource.objects.get(binding=uid)
    url = f"{path}/{source.id}"

    def send(op, key=secret, **data):
        raw = json.dumps(
            {"binding": uid, "profile": PROFILE, "target": target, "op": op, **data}
        ).encode()
        stamp = str(int(time.time()))
        signature = hmac.digest(
            key.encode(), stamp.encode() + b"." + raw, hashlib.sha256
        ).hex()
        return client.post(
            reverse("discovery-callback", kwargs={"binding": uid}),
            raw,
            content_type="application/json",
            HTTP_DISCOVERY_TIME=stamp,
            HTTP_DISCOVERY_SIGNATURE=signature,
        )

    assert post(url + "/validate", {"key": str(uuid4())}).status_code == 202
    assert send("poll", key="invalid").status_code == 403
    assert send("poll", target={**target, "table": "other"}).status_code == 403
    job = send("poll").json()
    assert job["intent"] == "validate"
    assert (
        send(
            "submit",
            run=job["run"],
            attempt=job["attempt"],
            result={"reason": "ACCESS_OK"},
        ).status_code
        == 200
    )
    settings = {
        "key": str(uuid4()),
        "units": 100,
        "bytes": 1048576,
        "seconds": 120,
        "mode": "full",
        "hours": 1,
        "rule": "clarify",
        "frequency": 0,
    }
    assert post(url + "/run", dict(settings, frequency=24)).status_code == 400
    assert post(url + "/run", settings).status_code == 202
    job = send("poll").json()
    ack = {"run": job["run"], "attempt": job["attempt"]}
    report = {
        "reason": "END",
        "bytes": 400,
        "selected": 18,
        "columns": {
            "note": {
                "inspected": 18,
                "matched": 4,
                "matches": {"EMAIL_ADDRESS": 3, "UK_POSTCODE": 2},
            }
        },
    }
    assert send("submit", **ack, result=dict(report, raw="secret")).status_code == 403
    assert send("submit", **ack, result=report).status_code == 200
    assert send("submit", **ack, result=report).status_code == 403
    response = client.get(url).json()["data"]["attributes"]["overview"]
    assert len(response["issues"]) == 2
    assert response["latest"]["summary"]["columns"] == report["columns"]
    workloads = reverse("workload-list")
    items = client.get(workloads).json()["data"]
    item = next(item for item in items if item["attributes"]["name"] == "Checkout")
    location = reverse("workload-detail", kwargs={"pk": item["id"]})
    view = client.get(location).json()["data"]["attributes"]["view"]
    table = next(
        n for n in view["nodes"] if n["service"] == "supabase" and n["kind"] == "table"
    )
    assert table["inspections"][0]["columns"] == report["columns"]
    assert not view["editable"]
    assert [h["reason"] for h in view["history"]] == [
        "Data Discovery",
        "Database connection",
    ]
    for checkpoint in view["history"]:
        params = {"filter[environment]": view["key"], "filter[at]": checkpoint["at"]}
        snapshot = client.get(location, params)
        assert snapshot.status_code == 200
        data = snapshot.json()["data"]
        historical = data["attributes"]["view"]
        assert data["id"] == item["id"] and historical["key"] == view["key"]
        assert historical["at"] == checkpoint["at"]
        notes = next(n for n in historical["nodes"] if n["kind"] == "table")
        assert len(notes["inspections"]) == (checkpoint["reason"] == "Data Discovery")
    f.write_text(json.dumps({uid: {**cfg, "columns": ["email"]}}))
    assert post(url + "/run", dict(settings, key=str(uuid4()))).status_code == 403
    f.write_text(json.dumps({uid: cfg}))
    assert post(url + "/run", dict(settings, key=str(uuid4()))).status_code == 202
    second = send("poll").json()
    assert (
        send(
            "submit",
            run=second["run"],
            attempt=second["attempt"],
            result=dict(report, reason="BYTE_LIMIT"),
        ).status_code
        == 200
    )
    current = client.get(location).json()["data"]["attributes"]["view"]
    latest = next(n for n in current["nodes"] if n["kind"] == "table")
    assert [(r["coverage"], r["previous"]) for r in latest["inspections"]] == [
        ("PARTIAL", False),
        ("FULL", True),
    ]
    historical = client.get(location, {"filter[at]": view["history"][0]["at"]}).json()[
        "data"
    ]["attributes"]["view"]
    assert (
        len(next(n for n in historical["nodes"] if n["kind"] == "table")["inspections"])
        == 1
    )
    from api.tests.test_discovery_detectors import ATTRS, SAMPLES, call

    created = call(client, "publish-detector", **ATTRS, confirm=True, samples=SAMPLES)
    ref = created.json()["data"]["id"]
    selection = dict(settings, key=str(uuid4()), detectors=[ref])
    assert post(url + "/run", selection).status_code == 202
    assert send("poll").status_code == 403
    selected = send("poll", engine="rules-v1").json()
    entity = "CUSTOM_" + ref.replace("-", "")
    assert selected["custom"] == [{"entity": entity, "definition": ATTRS["definition"]}]
    column = {"inspected": 18, "matched": 1, "matches": {entity: 1}}
    safe = dict(report, columns={"note": column})
    assert (
        send(
            "submit", run=selected["run"], attempt=selected["attempt"], result=safe
        ).status_code
        == 200
    )
    summary = client.get(url).json()["data"]["attributes"]["overview"]["latest"]
    assert summary["summary"]["columns"] == safe["columns"]
    assert "Payroll code" in summary["detector_labels"][entity]
    assert "EMP-" not in json.dumps(summary)
    assert post(url + "/run", dict(settings, key=str(uuid4()))).status_code == 202
    running = send("poll").json()
    assert "custom" not in running
    from api.models import AgentPolicy

    AgentPolicy.objects.filter(tenant_id=asset.tenant_id).update(discovery={})
    assert send("check", attempt=running["attempt"], run=running["run"]).json() == {
        "stop": True
    }
    revoked = source.runs.get(pk=running["run"])
    assert revoked.state == "CANCELLED" and "columns" not in revoked.summary
    assert client.get(location).status_code == 404
    for checkpoint in view["history"]:
        assert client.get(location, {"filter[at]": checkpoint["at"]}).status_code == 404
    assert not client.get(workloads).json()["data"]


@pytest.mark.django_db
def test_custom_supabase_counts_require_the_selected_revision():
    from data_discovery.supabase import summary

    entity = "CUSTOM_" + uuid4().hex
    counts = {"inspected": 1, "matched": 1, "matches": {entity: 1}}
    result = {"selected": 1, "bytes": 30, "reason": "END", "columns": {"note": counts}}
    limits = {"units": 2, "bytes": 1024}
    with pytest.raises(ValueError):
        summary(result, limits, ["note"])
    assert summary(result, limits, ["note"], {entity: "Code"})["matches"] == {entity: 1}
