"""Read deployed AWS HTTP routing without retaining exported API documents."""

import json
import re
from copy import deepcopy
from datetime import UTC, datetime
from time import monotonic

from architecture_evidence.aws_collector import AwsEvidenceRegion
from architecture_evidence.aws_http_paths import (
    Behaviour,
    Origin,
    cloudfront_viewer_routes,
    deployed_api_routes,
    valid_origin_path,
)
from architecture_evidence.aws_load_balancing import capture_load_balancers
from architecture_evidence.contract import content_digest, validate_snapshot
from botocore.exceptions import BotoCoreError

_API = re.compile(r"[a-z0-9]{3,24}")
_ORIGIN = re.compile(r"[A-Za-z0-9_.:/-]{1,160}")
_S3_ORIGIN = re.compile(
    r"([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\.s3"
    r"(?:[.-]([a-z]{2}-[a-z0-9-]{1,16}-[0-9]{1,2}))?\.amazonaws\.com",
    re.IGNORECASE,
)
_BUCKET_ALIASES = ("-s3alias", "--ol-s3", ".mrap", "--x-s3", "--table-s3")
_STAGE = re.compile(r"(?:\$default|[A-Za-z0-9_-]{1,128})")
_PATTERN = re.compile(r"[A-Za-z0-9./_~%*?-]{1,300}")
_REQUEST_BUDGET = 180
_TIME_BUDGET = 70
_MAX_DOCUMENT_BYTES = 1024 * 1024


def _project_export(region, service, resource, api_id, stage, *, rest):
    if rest:
        read, values = region.read(
            service,
            "get_export",
            scope=[api_id, stage],
            restApiId=api_id,
            stageName=stage,
            exportType="oas30",
            parameters={"extensions": "integrations"},
            accepts="application/json",
        )
    else:
        read, values = region.read(
            service,
            "export_api",
            scope=[api_id, stage],
            ApiId=api_id,
            StageName=stage,
            IncludeExtensions=True,
            OutputType="JSON",
            Specification="OAS30",
        )
    if not values:
        return []
    body = values[0].get("body")
    if body is None:
        region.gap(read, "unsupported-configuration", resource)
        return []
    try:
        data = body.read(_MAX_DOCUMENT_BYTES + 1)
        if len(data) > _MAX_DOCUMENT_BYTES:
            region.gap(read, "coverage-limit", resource)
            return []
        routes, truncated = deployed_api_routes(json.loads(data), stage)
    except (ValueError, BotoCoreError, RecursionError):
        region.gap(read, "unsupported-configuration", resource)
        return []
    finally:
        body.close()

    if truncated:
        region.gap(read, "coverage-limit", resource)
    for route in routes:
        if route.target is None:
            region.gap(read, "unsupported-configuration", resource)
            continue
        region.join(
            read,
            resource,
            route.target,
            "request",
            route.qualifier,
            {"stage": route.stage, "method": route.method, "path": route.path},
        )
    return [route for route in routes if region.target(route.target)[0] is not None]


def _capture_gateway(region, gateway, *, rest):
    if rest:
        read, apis = region.read(gateway, "get_rest_apis", "items")
    else:
        read, apis = region.read(gateway, "get_apis", "Items")
    origins = {}
    for api in apis:
        api_id = api.get("id" if rest else "ApiId", "")
        if not _API.fullmatch(api_id) or (
            not rest and api.get("ProtocolType") != "HTTP"
        ):
            region.gap(read, "unsupported-configuration")
            continue
        kind = "rest-api" if rest else "http-api"
        resource = region.resource(read, api_id, gateway, kind, derived=True)
        if rest:
            details, stages = region.read(
                gateway,
                "get_stages",
                "item",
                scope=api_id,
                paginated=False,
                restApiId=api_id,
            )
        else:
            details, stages = region.read(
                gateway, "get_stages", "Items", scope=api_id, ApiId=api_id
            )

        deployed = []
        for row in stages:
            stage = row.get("stageName" if rest else "StageName", "")
            deployment = row.get("deploymentId" if rest else "DeploymentId")
            if not deployment or not _STAGE.fullmatch(stage):
                region.gap(details, "unsupported-configuration", resource)
                continue
            deployed.extend(
                _project_export(region, gateway, resource, api_id, stage, rest=rest)
            )
        if not api.get(
            "disableExecuteApiEndpoint" if rest else "DisableExecuteApiEndpoint"
        ):
            origins[(region.region, api_id)] = (resource, deployed)
    return origins


def _distribution_origins(source, read, distribution, region):
    origins = {}
    ambiguous = set()
    for row in distribution.get("Origins", {}).get("Items", []):
        name, domain = row.get("Id", ""), row.get("DomainName", "")
        if not _ORIGIN.fullmatch(name) or not domain:
            region.gap(read, "unsupported-configuration", source)
            continue
        if name in origins:
            ambiguous.add(name)
        origin_path = row.get("OriginPath") or ""
        if not valid_origin_path(origin_path):
            region.gap(read, "unsupported-configuration", source)
            continue
        origins[name] = Origin(
            name, domain, origin_path, s3=isinstance(row.get("S3OriginConfig"), dict)
        )
    for name in ambiguous:
        origins.pop(name)
        region.gap(read, "conflicting-evidence", source)
    return origins


def _read_s3_bucket(region, bucket):
    read, rows = region.read(
        "s3",
        "head_bucket",
        scope=bucket,
        Bucket=bucket,
        ExpectedBucketOwner=region.account,
    )
    if not rows:
        return None
    response = rows[0]
    headers = response.get("ResponseMetadata", {}).get("HTTPHeaders", {})
    location = response.get("BucketRegion") or headers.get("x-amz-bucket-region")
    if location not in region.output["source"]["regions"] or location == "global":
        return None
    return read, location


def _s3_origin_target(region, origin, buckets):
    match = _S3_ORIGIN.fullmatch(origin.domain)
    if not match:
        return None
    bucket, hint = match.groups()
    bucket = bucket.lower()
    hint = hint.lower() if hint else None
    if bucket.endswith(_BUCKET_ALIASES) or ".." in bucket:
        return None
    if hint and hint not in region.output["source"]["regions"]:
        return None
    if bucket not in buckets:
        buckets[bucket] = _read_s3_bucket(region, bucket)
    found = buckets[bucket]
    if not found:
        return None
    read, location = found
    if hint and hint != location:
        return None
    owner_region = AwsEvidenceRegion(
        region.session, region.output, location, region.budget
    )
    target = owner_region.resource(
        read, f"arn:aws:s3:::{bucket}", "s3", "bucket", derived=True
    )
    return target, owner_region.by_id[target]["evidence"]


def _distribution_behaviours(
    source, read, distribution, origins, api_origins, region, buckets
):
    configured = distribution.get("CacheBehaviors", {}).get("Items", [])
    default = distribution.get("DefaultCacheBehavior")
    rows = [*configured, default] if default else configured
    unsupported_pattern = False
    behaviours = []
    for priority, row in enumerate(rows):
        name = row.get("TargetOriginId")
        origin = origins.get(name)
        pattern = row.get("PathPattern", "*")
        if not _PATTERN.fullmatch(pattern):
            unsupported_pattern = True
            region.gap(read, "unsupported-configuration", source)
            continue
        dynamic = any(
            row.get(key, {}).get("Quantity", 0)
            for key in ("LambdaFunctionAssociations", "FunctionAssociations")
        )
        api = origin and api_origins.get(origin.api)
        target = api[0] if api else None
        supporting_evidence = ()
        if origin and origin.s3 and not dynamic:
            confirmed = _s3_origin_target(region, origin, buckets)
            if confirmed:
                target, supporting_evidence = confirmed
            else:
                # Preserve only a scoped reference. This is not proof of ownership.
                match = _S3_ORIGIN.fullmatch(origin.domain)
                if (
                    match
                    and not match[1].endswith(_BUCKET_ALIASES)
                    and ".." not in match[1]
                ):
                    references = region.by_id[source].setdefault("originReferences", [])
                    digest = content_digest(
                        [region.account, match[1].lower(), (match[2] or "").lower()]
                    )
                    if digest not in references and len(references) < 100:
                        references.append(digest)
        if target is None:
            region.gap(read, "unresolved-target", source)
        else:
            settings = {
                "priority": priority,
                "origin": name,
                "state": "enabled",
                "pattern": pattern,
            }
            if origin.path:
                settings["originPath"] = origin.path
            region.binding(
                read,
                source,
                target,
                "request",
                f"behavior/{priority}/{name}",
                settings,
                supporting_evidence=supporting_evidence,
            )
        behaviours.append(
            Behaviour(
                priority,
                pattern,
                name or "",
                frozenset(row.get("AllowedMethods", {}).get("Items", [])),
                dynamic=dynamic,
            )
        )
    if any(behaviour.dynamic for behaviour in behaviours):
        region.gap(read, "dynamic-target", source)
    return [] if unsupported_pattern else behaviours


def _capture_cloudfront(region, api_origins):
    read, distributions = region.read("cloudfront", "list_distributions", "Items")
    routes = {key: candidate[1] for key, candidate in api_origins.items()}
    buckets = {}
    for distribution in distributions:
        source = region.resource(
            read, distribution.get("ARN"), "cloudfront", "distribution"
        )
        if source is None:
            continue
        for hostname in distribution.get("Aliases", {}).get("Items", [])[:30]:
            region.configured_hostname(read, source, hostname)
        if not distribution.get("Enabled") or distribution.get("Status") != "Deployed":
            region.gap(read, "unsupported-configuration", source)
            continue
        origins = _distribution_origins(source, read, distribution, region)
        behaviours = _distribution_behaviours(
            source, read, distribution, origins, api_origins, region, buckets
        )
        viewer_routes, truncated = cloudfront_viewer_routes(behaviours, origins, routes)
        for path in viewer_routes:
            target = api_origins[path.origin.api][0]
            qualifier = f"viewer/{path.behaviour.priority}/{path.route.qualifier}"
            region.binding(
                read,
                source,
                target,
                "request",
                qualifier,
                {
                    "priority": path.behaviour.priority,
                    "origin": path.origin.id,
                    "stage": path.route.stage,
                    "method": path.route.method,
                    "path": path.path,
                },
            )
        if truncated:
            region.gap(read, "coverage-limit", source)


def capture_request_routes(session, evidence):
    source = evidence["source"]
    if source["cloud"] != "aws" or source["mode"] != "full":
        return evidence
    output = deepcopy(evidence)
    budget = {"remaining": _REQUEST_BUDGET, "deadline": monotonic() + _TIME_BUDGET}
    output["source"]["services"] = sorted(
        set(source["services"])
        | {"acm", "apigateway", "apigatewayv2", "cloudfront", "dns", "elbv2", "s3"}
    )
    output["source"]["regions"] = sorted(set(source["regions"]) | {"global"})
    api_origins = {}
    for name in source["regions"]:
        if name == "global":
            continue
        region = AwsEvidenceRegion(session, output, name, budget)
        candidates = _capture_gateway(region, "apigateway", rest=True)
        http = _capture_gateway(region, "apigatewayv2", rest=False)
        capture_load_balancers(region)
        for scope in candidates.keys() & http.keys():
            # The endpoint identifier alone cannot select between two exported APIs.
            candidates.pop(scope)
            http.pop(scope)
        api_origins.update(candidates)
        api_origins.update(http)
    edge_region = AwsEvidenceRegion(
        session, output, "global", budget, endpoint_region="us-east-1"
    )
    _capture_cloudfront(edge_region, api_origins)
    output["window"]["endedAt"] = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    validate_snapshot(output)
    return output
