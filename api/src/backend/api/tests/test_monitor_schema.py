"""Check the served OpenAPI document, including shared JSON:API response components."""

import json

import pytest

MEDIA = "application/vnd.api+json"


def resource(document, response):
    schemas = document["components"]["schemas"]

    def resolve(node):
        if "$ref" in node:
            return schemas[node["$ref"].rsplit("/", 1)[1]]
        return node

    envelope = resolve(response["content"][MEDIA]["schema"])
    data = resolve(envelope["properties"]["data"])
    return resolve(data.get("items", data))


@pytest.mark.django_db
def test_monitor_schema(client):
    result = client.get(
        "/api/v1/schema?format=json", HTTP_ACCEPT="application/vnd.oai.openapi+json"
    )
    assert result.status_code == 200
    schema = json.loads(result.content)
    paths = schema["paths"]
    assert "post" not in paths["/api/v1/alerts/inbox"]
    for suffix, method, kind, fields in (
        ("alerts/inbox/{id}/timeline", "get", "monitor-timelines", {"issues", "state"}),
        ("alerts/inbox/{id}/operate", "post", "monitor-timelines", {"issues", "state"}),
        (
            "alerts/rules/preview",
            "post",
            "alert-rule-previews",
            {"coverage", "matched", "summary"},
        ),
        (
            "alerts/rules/{id}/health",
            "get",
            "alert-health",
            {"missing", "last_success"},
        ),
        (
            "alerts/inbox/{id}/matches",
            "get",
            "alert-matches",
            {"matches", "availability"},
        ),
        ("alerts/recipients", "get", "alert-recipients", {"status", "email"}),
        (
            "realtime/coverage",
            "get",
            "realtime-coverage",
            {"regions", "globals", "register"},
        ),
        ("data-discovery/access", "get", "discovery-access", {"rights", "roles"}),
        ("data-discovery/access", "post", "discovery-access", {"rights", "rules"}),
        (
            "data-discovery/candidates",
            "get",
            "discovery-candidates",
            {"kind", "registered", "observed"},
        ),
        (
            "data-discovery/prepare",
            "post",
            "discovery-setup",
            {"digest", "ticket", "retention"},
        ),
        ("data-discovery/approve", "post", "discovery-setup", {"source", "state"}),
        (
            "data-discovery/{id}/approval",
            "get",
            "discovery-setup",
            {"digest", "template"},
        ),
        (
            "data-discovery/{id}/handoff",
            "post",
            "discovery-setup",
            {"runtime", "ticket", "stack"},
        ),
        (
            "data-discovery/{id}/complete",
            "post",
            "discovery-setup",
            {"runtime", "state"},
        ),
        ("data-discovery/disconnect", "post", "discovery-setup", {"source", "state"}),
        ("agents", "get", "agents", {"available", "can_start"}),
        ("agent-jobs/policy", "get", "agent-policies", {"rules", "roles"}),
        ("agent-jobs/cost-onboarding", "post", "cost-onboarding", {"state", "setup"}),
    ):
        response = paths["/api/v1/" + suffix][method]["responses"]["200"]
        obj = resource(schema, response)
        assert "id" in obj["properties"], suffix
        assert obj["properties"]["type"]["enum"] == [kind]
        assert fields <= obj["properties"]["attributes"]["properties"].keys()

    for action, method, code, kind, fields in (
        (
            "detectors",
            "get",
            "200",
            "discovery-detectors",
            {"name", "classification", "definition", "enabled"},
        ),
        (
            "draft-detector",
            "post",
            "200",
            "discovery-detector-drafts",
            {"definition", "samples"},
        ),
        (
            "test-detector",
            "post",
            "200",
            "discovery-detector-tests",
            {"counts", "spans"},
        ),
        (
            "publish-detector",
            "post",
            "201",
            "discovery-detectors",
            {"family", "revision", "at"},
        ),
    ):
        response = paths["/api/v1/data-discovery/" + action][method]["responses"][code]
        obj = resource(schema, response)
        assert obj["properties"]["type"]["enum"] == [kind], action
        assert fields <= obj["properties"]["attributes"]["properties"].keys(), action

    def request_fields(route):
        request = paths["/api/v1/" + route]["post"]["requestBody"]
        return resource(schema, request)["properties"]["attributes"]["properties"]

    for route in ["alerts/rules", "alerts/rules/preview"]:
        assert set(request_fields(route)["source"]["enum"]) == {
            "scan",
            "realtime",
            "either",
        }
    assert set(request_fields("alerts/inbox/{id}/operate")["operation"]["enum"]) == {
        "mute",
        "unmute",
        "assign_to_me",
        "acknowledge",
    }
    changes = request_fields("architecture-designs/{id}/revisions")["changes"]
    assert set(changes["items"]["required"]) == {"operation", "resourceId", "value"}
    artifact = paths["/api/v1/agent-jobs/{id}/artifact"]["get"]["responses"]["200"]
    assert set(artifact["content"]) == {"application/json"}
