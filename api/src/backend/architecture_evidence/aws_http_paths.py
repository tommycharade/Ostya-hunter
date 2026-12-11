"""Project literal deployed HTTP paths and join them to CloudFront behaviours."""

import re
from dataclasses import dataclass
from fnmatch import fnmatchcase

_METHODS = {
    "delete",
    "get",
    "head",
    "options",
    "patch",
    "post",
    "put",
    "x-amazon-apigateway-any-method",
}
_PATH = re.compile(r"/[A-Za-z0-9./_~%{}+-]{0,300}")
_ORIGIN_PATH = re.compile(r"/[A-Za-z0-9./_~%-]{0,300}")
_BEHAVIOUR_PATTERN = re.compile(r"[A-Za-z0-9./_~%*?-]{1,300}")
_STAGE = re.compile(r"(?:[A-Za-z0-9_-]{1,128}|\$default)")
_FUNCTION = r"arn:[a-z0-9-]+:lambda:[a-z0-9-]+:[0-9]{12}:function:[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)?"
_LAMBDA_URI = re.compile(
    rf"arn:[a-z0-9-]+:apigateway:[a-z0-9-]+:lambda:path/2015-03-31/functions/({_FUNCTION})/invocations"
)
_API_DOMAIN = re.compile(
    r"([a-z0-9]+)\.execute-api\.([a-z0-9-]+)\.amazonaws\.com(?:\.cn)?",
    re.IGNORECASE,
)
_PROJECTION_LIMIT = 100


@dataclass(frozen=True)
class ApiRoute:
    stage: str
    method: str
    path: str
    target: str | None
    qualifier: str

    @property
    def literal_request_path(self):
        if (
            "{" in self.path
            or "}" in self.path
            or "%" in self.path
            or self.path == "/$default"
            or {"", ".", ".."} & set(self.path[1:].rstrip("/").split("/"))
            and self.path != "/"
        ):
            return None
        prefix = "" if self.stage == "$default" else "/" + self.stage
        return prefix + self.path


@dataclass(frozen=True)
class Origin:
    id: str
    domain: str
    path: str
    s3: bool = False

    @property
    def api(self):
        if self.s3:
            return None
        match = _API_DOMAIN.fullmatch(self.domain)
        return (match[2], match[1]) if match else None


@dataclass(frozen=True)
class Behaviour:
    priority: int
    pattern: str
    origin_id: str
    methods: frozenset[str]
    dynamic: bool = False


@dataclass(frozen=True)
class ViewerRoute:
    behaviour: Behaviour
    origin: Origin
    path: str
    route: ApiRoute


def _lambda_uri(integration):
    if not isinstance(integration, dict) or integration.get("type") != "aws_proxy":
        return None
    uri = integration.get("uri")
    if not isinstance(uri, str):
        return None
    if wrapper := _LAMBDA_URI.fullmatch(uri):
        return wrapper[1]
    return uri if re.fullmatch(_FUNCTION, uri) else None


def deployed_api_routes(document, stage):
    """Read safe route identifiers and exact integration ARNs from a stage export."""
    if not isinstance(stage, str) or not _STAGE.fullmatch(stage):
        return [], False
    paths = document.get("paths") if isinstance(document, dict) else None
    if not isinstance(paths, dict):
        return [], False

    component_sections = document.get("components", {})
    shared = (
        component_sections.get("x-amazon-apigateway-integrations", {})
        if isinstance(component_sections, dict)
        else {}
    )
    references = shared if isinstance(shared, dict) else {}
    routes = []
    for path, operations in paths.items():
        if (
            not isinstance(operations, dict)
            or not isinstance(path, str)
            or (path != "/$default" and not _PATH.fullmatch(path))
        ):
            continue
        for method, definition in operations.items():
            if method not in _METHODS or not isinstance(definition, dict):
                continue
            integration = definition.get("x-amazon-apigateway-integration")
            if isinstance(integration, dict) and "$ref" in integration:
                reference = integration["$ref"]
                prefix = "#/components/x-amazon-apigateway-integrations/"
                integration = (
                    references.get(reference[len(prefix) :])
                    if isinstance(reference, str) and reference.startswith(prefix)
                    else None
                )
            verb = (
                "ANY" if method == "x-amazon-apigateway-any-method" else method.upper()
            )
            # The stage, verb and route path are the deployed binding's identity.
            stage_key = "default" if stage == "$default" else f"named/{stage}"
            route_key = "default" if path == "/$default" else f"route{path}"
            key = f"stage/{stage_key}/{verb}/{route_key}"
            routes.append(ApiRoute(stage, verb, path, _lambda_uri(integration), key))
            if len(routes) == _PROJECTION_LIMIT + 1:
                return routes[:_PROJECTION_LIMIT], True
    return routes, False


def _matches(pattern, path):
    return fnmatchcase(path, "/" + pattern.lstrip("/"))


def cloudfront_viewer_routes(behaviours, origins, api_routes):
    """Resolve only viewer paths proven by the ordered CloudFront configuration.

    Custom domains, ambiguous origins and dynamic deployed routes stay unresolved.
    An unmatched viewer request still goes to its CloudFront origin, but cannot
    be drawn as a call to a particular API method or integration.
    """
    ordered = sorted(behaviours, key=lambda item: item.priority)
    if any(not _BEHAVIOUR_PATTERN.fullmatch(item.pattern) for item in ordered):
        return [], False
    output = []
    for behaviour in ordered:
        # Dynamic behaviours still take precedence when matching viewer paths.
        if behaviour.dynamic:
            continue
        origin = origins.get(behaviour.origin_id)
        if origin is None or origin.api is None or not valid_origin_path(origin.path):
            continue
        prefix = origin.path.rstrip("/")
        for route in api_routes.get(origin.api, ()):
            target = route.literal_request_path
            if not target or route.target is None:
                continue
            if prefix and not (target == prefix or target.startswith(prefix + "/")):
                continue
            viewer = target[len(prefix) :] or "/"
            matched = next(
                (item for item in ordered if _matches(item.pattern, viewer)), None
            )
            if matched != behaviour:
                continue
            if route.method != "ANY" and route.method not in behaviour.methods:
                continue
            output.append(ViewerRoute(behaviour, origin, viewer, route))
            if len(output) == _PROJECTION_LIMIT + 1:
                return output[:_PROJECTION_LIMIT], True
    return output, False


def valid_origin_path(path):
    return path == "" or (
        bool(_ORIGIN_PATH.fullmatch(path))
        and "%" not in path
        and (path == "/" or not {"", ".", ".."} & set(path[1:].rstrip("/").split("/")))
    )
