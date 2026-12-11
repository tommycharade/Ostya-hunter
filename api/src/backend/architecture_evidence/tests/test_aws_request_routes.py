import json
from io import BytesIO

import pytest
from architecture_evidence.aws_network import capture_aws_network
from architecture_evidence.aws_request_routes import capture_request_routes
from architecture_evidence.contract import content_digest, resource_id
from architecture_evidence.generation import _matches_plan
from botocore.exceptions import ClientError

ACCOUNT = "123456789012"
REGION = "eu-west-2"
FUNCTION = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:orders"
EDGE = f"arn:aws:cloudfront::{ACCOUNT}:distribution/EXAMPLE"
ALB = f"arn:aws:elasticloadbalancing:{REGION}:{ACCOUNT}:loadbalancer/app/example/abc"
GROUP = f"arn:aws:elasticloadbalancing:{REGION}:{ACCOUNT}:targetgroup/example/abc"
LISTENER = (
    f"arn:aws:elasticloadbalancing:{REGION}:{ACCOUNT}:listener/app/example/abc/def"
)


def network():
    evidence = capture_aws_network(
        None,
        "11111111-1111-1111-1111-111111111111",
        "22222222-2222-2222-2222-222222222222",
        ACCOUNT,
        [],
    )
    evidence["source"]["regions"] = [REGION]
    evidence["source"]["services"].append("lambda")
    evidence["coverage"].append(
        {
            "id": "functions",
            "region": REGION,
            "service": "lambda",
            "source": "provider",
            "operation": "ListFunctions",
            "status": "collected",
            "count": 1,
        }
    )
    evidence["evidence"].append(
        {
            "id": "finding-function",
            "readId": "functions",
            "digest": content_digest(FUNCTION),
        }
    )
    evidence["resources"].append(
        {
            "id": resource_id("aws", ACCOUNT, REGION, "lambda", "function", FUNCTION),
            "region": REGION,
            "service": "lambda",
            "kind": "function",
            "nativeId": FUNCTION,
            "accountId": ACCOUNT,
            "evidence": ["finding-function"],
        }
    )
    return evidence


class Gateway:
    def get_rest_apis(self, *, limit):
        assert limit == 30
        return {"items": [{"id": "ordersabc"}, {"id": "ordersxyz"}]}

    def get_stages(self, *, restApiId):
        assert restApiId in {"ordersabc", "ordersxyz"}
        return {"item": [{"stageName": "live", "deploymentId": "deployed"}]}

    def get_export(self, **params):
        assert params["stageName"] == "live"
        assert params["parameters"] == {"extensions": "integrations"}
        paths = (
            {"/orders": ["get", "post"], "/orders/{id}": ["get"]}
            if params["restApiId"] == "ordersabc"
            else {"/help": ["get"]}
        )
        return {
            "body": BytesIO(
                json.dumps(
                    {
                        "paths": {
                            path: {
                                method: {
                                    "x-amazon-apigateway-integration": {
                                        "type": "aws_proxy",
                                        "uri": FUNCTION,
                                        "requestTemplates": {
                                            "application/json": "never-persist"
                                        },
                                    }
                                }
                                for method in methods
                            }
                            for path, methods in paths.items()
                        },
                    }
                ).encode()
            )
        }


class HttpGateway:
    def get_apis(self, *, MaxResults):
        assert MaxResults == "30"
        return {"Items": []}


class Distribution:
    def list_distributions(self, *, MaxItems):
        assert MaxItems == "30"
        return {
            "DistributionList": {
                "Items": [
                    {
                        "ARN": EDGE,
                        "Enabled": True,
                        "Status": "Deployed",
                        "Aliases": {"Items": ["orders.example.com"]},
                        "Origins": {
                            "Items": [
                                {
                                    "Id": "orders",
                                    "DomainName": f"ordersabc.execute-api.{REGION}.amazonaws.com",
                                    "OriginPath": "/live",
                                },
                                {
                                    "Id": "help",
                                    "DomainName": f"ordersxyz.execute-api.{REGION}.amazonaws.com",
                                    "OriginPath": "/live",
                                },
                            ]
                        },
                        "CacheBehaviors": {
                            "Items": [
                                {
                                    "TargetOriginId": "orders",
                                    "PathPattern": "/orders*",
                                    "AllowedMethods": {"Items": ["GET", "POST"]},
                                },
                            ]
                        },
                        "DefaultCacheBehavior": {
                            "TargetOriginId": "help",
                            "AllowedMethods": {"Items": ["GET"]},
                        },
                    }
                ]
            }
        }


class FixtureSession:
    def client(self, service, *, region_name, config):
        assert config.connect_timeout == 3
        if service == "cloudfront":
            assert region_name == "us-east-1"
            return Distribution()
        assert region_name == REGION
        return {
            "apigateway": Gateway,
            "apigatewayv2": HttpGateway,
            "elbv2": LoadBalancing,
        }[service]()


class LoadBalancing:
    def describe_load_balancers(self, *, PageSize):
        assert PageSize == 30
        return {"LoadBalancers": [{"LoadBalancerArn": ALB, "Type": "application"}]}

    def describe_listeners(self, *, PageSize, LoadBalancerArn):
        assert PageSize == 30
        assert LoadBalancerArn == ALB
        return {
            "Listeners": [
                {
                    "ListenerArn": LISTENER,
                    "Port": 443,
                    "Protocol": "HTTPS",
                    "DefaultActions": [{"Type": "forward", "TargetGroupArn": GROUP}],
                }
            ]
        }

    def describe_rules(self, *, PageSize, ListenerArn):
        assert PageSize == 30
        assert ListenerArn == LISTENER
        return {"Rules": [{"IsDefault": True}]}

    def describe_target_health(self, *, TargetGroupArn):
        assert TargetGroupArn == GROUP
        return {
            "TargetHealthDescriptions": [
                {"Target": {"Id": FUNCTION}},
                {"Target": {"Id": "192.0.2.10", "Port": 80}},
            ]
        }


def test_capture_reads_exported_stages_and_preserves_viewer_routes():
    snapshot = capture_request_routes(FixtureSession(), network())
    assert {"global", REGION} == set(snapshot["source"]["regions"])
    assert "never-persist" not in json.dumps(snapshot)
    links = snapshot["relationships"]
    api_edges = [edge for edge in links if edge["qualifier"].startswith("stage/")]
    front_routes = [edge for edge in links if edge["qualifier"].startswith("viewer/")]
    assert len(api_edges) == 4
    assert len({edge["id"] for edge in api_edges}) == 4
    assert {edge["target"] for edge in api_edges} == {snapshot["resources"][0]["id"]}
    assert {
        (
            edge["settings"]["path"],
            edge["settings"]["method"],
            edge["settings"]["origin"],
        )
        for edge in front_routes
    } == {
        ("/help", "GET", "help"),
        ("/orders", "GET", "orders"),
        ("/orders", "POST", "orders"),
    }
    listener = next(edge for edge in links if edge["qualifier"].startswith("listener/"))
    assert listener["settings"] == {"protocol": "HTTPS", "port": 443}
    registered = next(edge for edge in links if edge["qualifier"] == "registration")
    assert registered["source"] == listener["target"]
    assert registered["target"] == snapshot["resources"][0]["id"]
    alias = next(
        node
        for node in snapshot["resources"]
        if node["nativeId"] == "orders.example.com"
    )
    assert any(
        edge["qualifier"] == "configured-hostname"
        and edge["target"] == alias["id"]
        and edge["kind"] == "configuration"
        for edge in links
    )
    assert any(gap["reason"] == "unresolved-target" for gap in snapshot["gaps"])


@pytest.mark.parametrize("sticky", [False, True])
def test_zero_weight_target_is_retained_without_a_primary_route(monkeypatch, sticky):
    listeners = LoadBalancing.describe_listeners
    other = f"arn:aws:elasticloadbalancing:{REGION}:{ACCOUNT}:targetgroup/active/def"

    def weighted(self, **kwargs):
        result = listeners(self, **kwargs)
        result["Listeners"][0]["DefaultActions"] = [
            {
                "Type": "forward",
                "ForwardConfig": {
                    "TargetGroups": [
                        {"TargetGroupArn": GROUP, "Weight": 0},
                        {"TargetGroupArn": other, "Weight": 100},
                    ],
                    "TargetGroupStickinessConfig": {"Enabled": sticky},
                },
            }
        ]
        return result

    def registered(self, *, TargetGroupArn):
        assert TargetGroupArn in {GROUP, other}
        return {"TargetHealthDescriptions": [{"Target": {"Id": FUNCTION}}]}

    monkeypatch.setattr(LoadBalancing, "describe_listeners", weighted)
    monkeypatch.setattr(LoadBalancing, "describe_target_health", registered)
    snapshot = capture_request_routes(FixtureSession(), network())
    edges = sorted(
        (
            edge
            for edge in snapshot["relationships"]
            if edge["qualifier"].startswith("listener/")
        ),
        key=lambda edge: edge["id"],
    )
    weights = {
        f"e{index}": edge["settings"]["weight"]
        for index, edge in enumerate(edges, start=1)
    }
    assert len(edges) == 2 and set(weights.values()) == {0, 100}
    resource_ids = {edges[0]["source"], *(edge["target"] for edge in edges)}
    selection = {
        "resourceIds": sorted(resource_ids),
        "relationshipIds": [edge["id"] for edge in edges],
    }
    plan = {
        "title": "Weighted forwarding",
        "direction": "LR",
        "nodes": ["n1", "n2", "n3"],
        "connections": [
            {"id": alias, "caption": "Configured target", "journey": "Request"}
            for alias in weights
        ],
        "primary": [alias for alias, weight in weights.items() if weight == 100],
    }
    assert _matches_plan(plan, snapshot, selection)
    plan["primary"] = list(weights)
    assert not _matches_plan(plan, snapshot, selection)


@pytest.mark.parametrize(
    "association_position, expected",
    [
        ("default", {("/orders", "GET"), ("/orders", "POST")}),
        ("first-match", {("/help", "GET")}),
        ("unsupported-pattern", set()),
    ],
)
def test_cloudfront_preserves_static_paths_without_bypassing_behaviour_priority(
    monkeypatch, association_position, expected
):
    distribution = Distribution.list_distributions

    def with_edge_function(self, *, MaxItems):
        result = distribution(self, MaxItems=MaxItems)
        config = result["DistributionList"]["Items"][0]
        if association_position == "default":
            config["DefaultCacheBehavior"]["FunctionAssociations"] = {"Quantity": 1}
        else:
            config["CacheBehaviors"]["Items"].insert(
                0,
                {
                    "TargetOriginId": "help",
                    "PathPattern": (
                        "/orders"
                        if association_position == "first-match"
                        else "/[orders]"
                    ),
                    "AllowedMethods": {"Items": ["GET"]},
                    "FunctionAssociations": {"Quantity": 1},
                },
            )
        return result

    monkeypatch.setattr(Distribution, "list_distributions", with_edge_function)
    snapshot = capture_request_routes(FixtureSession(), network())
    assert {
        (edge["settings"]["path"], edge["settings"]["method"])
        for edge in snapshot["relationships"]
        if edge["qualifier"].startswith("viewer/")
    } == expected
    reason = (
        "unsupported-configuration"
        if association_position == "unsupported-pattern"
        else "dynamic-target"
    )
    assert any(gap["reason"] == reason for gap in snapshot["gaps"])


@pytest.mark.parametrize(
    "access, expected_read, linked",
    [
        ("owned", "collected", True),
        ("wrong-owner", "denied", False),
        ("outside-scope", "collected", False),
        ("custom-origin", None, False),
    ],
)
def test_cloudfront_links_only_proven_s3_origins(
    monkeypatch, access, expected_read, linked
):
    distribution = Distribution.list_distributions
    bucket_name = "example-architecture-assets"
    bucket_arn = f"arn:aws:s3:::{bucket_name}"

    def with_s3(self, *, MaxItems):
        result = distribution(self, MaxItems=MaxItems)
        config = result["DistributionList"]["Items"][0]
        config["Origins"]["Items"].append(
            {
                "Id": "assets",
                "DomainName": f"{bucket_name}.s3.amazonaws.com",
                "OriginPath": "/public",
                (
                    "CustomOriginConfig"
                    if access == "custom-origin"
                    else "S3OriginConfig"
                ): {},
            }
        )
        config["CacheBehaviors"]["Items"][0:0] = [
            {
                "TargetOriginId": "assets",
                "PathPattern": pattern,
                "AllowedMethods": {"Items": ["GET", "HEAD"]},
            }
            for pattern in ("/embed.html", "/assets/*")
        ]
        return result

    class BucketClient:
        def head_bucket(self, **kwargs):
            assert kwargs == {"Bucket": bucket_name, "ExpectedBucketOwner": ACCOUNT}
            if access == "wrong-owner":
                raise ClientError(
                    {
                        "Error": {"Code": "403", "Message": "Forbidden"},
                        "ResponseMetadata": {
                            "HTTPStatusCode": 403,
                            "HTTPHeaders": {"x-amz-bucket-region": REGION},
                        },
                    },
                    "HeadBucket",
                )
            return {
                "ResponseMetadata": {
                    "HTTPHeaders": {
                        "x-amz-bucket-region": (
                            "us-west-1" if access == "outside-scope" else REGION
                        ),
                    }
                }
            }

    class S3Session(FixtureSession):
        def client(self, service, *, region_name, config):
            if service == "s3":
                assert region_name == "us-east-1"
                return BucketClient()
            return super().client(service, region_name=region_name, config=config)

    monkeypatch.setattr(Distribution, "list_distributions", with_s3)
    snapshot = capture_request_routes(S3Session(), network())
    reads = [read for read in snapshot["coverage"] if read["operation"] == "HeadBucket"]
    assert [read["status"] for read in reads] == (
        [expected_read] if expected_read else []
    )
    targets = [item for item in snapshot["resources"] if item["nativeId"] == bucket_arn]
    origins = [
        edge
        for edge in snapshot["relationships"]
        if edge["qualifier"].startswith("behavior/")
        and edge["settings"]["origin"] == "assets"
    ]
    if linked:
        assert len(targets) == 1 and targets[0]["region"] == REGION
        assert {
            (edge["settings"]["priority"], edge["settings"]["pattern"])
            for edge in origins
        } == {(0, "/embed.html"), (1, "/assets/*")}
        assert {edge["target"] for edge in origins} == {targets[0]["id"]}
        assert all(
            set(targets[0]["evidence"]) <= set(edge["evidence"]) for edge in origins
        )
        assert {edge["settings"]["originPath"] for edge in origins} == {"/public"}
    else:
        assert not origins and not targets
        assert any(row["reason"] == "unresolved-target" for row in snapshot["gaps"])
    assert {
        (edge["settings"]["path"], edge["settings"]["method"])
        for edge in snapshot["relationships"]
        if edge["qualifier"].startswith("viewer/")
    } == {("/orders", "GET"), ("/orders", "POST"), ("/help", "GET")}
