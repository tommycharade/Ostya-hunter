import json
from dataclasses import asdict

from architecture_evidence.aws_http_paths import (
    Behaviour,
    Origin,
    cloudfront_viewer_routes,
    deployed_api_routes,
)

FUNCTION = "arn:aws:lambda:eu-west-2:123456789012:function:order"
URI = f"arn:aws:apigateway:eu-west-2:lambda:path/2015-03-31/functions/{FUNCTION}/invocations"


def test_stage_export_and_ordered_origins_keep_parallel_paths():
    binding = {
        "type": "aws_proxy",
        "uri": URI,
        "requestTemplates": {"application/json": "discard-me"},
    }
    namespace = "x-amazon-apigateway-integration"
    document = {
        "paths": {
            "/orders/list": {"get": {namespace: binding}},
            "/orders/find": {"post": {namespace: binding}},
            "/orders/{id}": {"get": {namespace: binding}},
            "/health": {
                "get": {
                    namespace: {"type": "aws_proxy", "uri": "https://unknown.invalid"}
                }
            },
        },
    }
    routes, truncated = deployed_api_routes(document, "live")
    assert not truncated
    assert len(routes) == 4
    assert len({route.qualifier for route in routes}) == 4
    assert sum(route.target == FUNCTION for route in routes) == 3
    assert "discard-me" not in json.dumps([asdict(route) for route in routes])

    origins = {
        "api": Origin("api", "abc.execute-api.eu-west-2.amazonaws.com", "/live"),
        "web": Origin("web", "example.invalid", ""),
    }
    behaviours = [
        Behaviour(0, "/orders/find", "api", frozenset({"POST"})),
        Behaviour(1, "/orders/*", "api", frozenset({"GET", "POST"})),
        Behaviour(2, "*", "web", frozenset({"GET"})),
    ]
    paths, truncated = cloudfront_viewer_routes(
        behaviours, origins, {("eu-west-2", "abc"): routes}
    )
    assert not truncated
    assert [
        (path.behaviour.priority, path.path, path.route.method) for path in paths
    ] == [
        (0, "/orders/find", "POST"),
        (1, "/orders/list", "GET"),
    ]


def test_other_behaviour_wins_and_http_export_can_reference_integration():
    reference = "#/components/x-amazon-apigateway-integrations/orders"
    document = {
        "components": {
            "x-amazon-apigateway-integrations": {
                "orders": {"type": "aws_proxy", "uri": FUNCTION},
            }
        },
        "paths": {
            "/orders": {
                "get": {"x-amazon-apigateway-integration": {"$ref": reference}}
            },
        },
    }
    routes, _ = deployed_api_routes(document, "$default")
    assert routes[0].target == FUNCTION
    assert routes[0].literal_request_path == "/orders"
    origins = {
        "web": Origin("web", "example.invalid", ""),
        "api": Origin("api", "abc.execute-api.eu-west-2.amazonaws.com", ""),
    }
    behaviours = [
        Behaviour(0, "/orders", "web", frozenset({"GET"})),
        Behaviour(1, "*", "api", frozenset({"GET"})),
    ]
    paths, _ = cloudfront_viewer_routes(
        behaviours, origins, {("eu-west-2", "abc"): routes}
    )
    assert paths == []
