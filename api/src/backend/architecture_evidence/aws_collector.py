"""Bounded reads and scoped resource bindings for AWS architecture evidence."""

import re
from time import monotonic

from architecture_evidence.contract import content_digest, relationship_id, resource_id
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError, UnknownEndpointError

_CONFIG = Config(connect_timeout=3, read_timeout=5, retries={"total_max_attempts": 1})
_NATIVE_KEY = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,159}")
_SECURITY_GROUP = re.compile(r"sg-[0-9a-f]{8,17}")
_CONFIGURED_HOSTNAME = re.compile(r"(?:\*\.)?[a-z0-9](?:[a-z0-9.-]{0,250}[a-z0-9])?")
_ARN = re.compile(
    r"arn:[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]*:[0-9]{12}:[A-Za-z0-9_.:/-]{1,700}"
)
_DENIALS = {"AccessDenied", "AccessDeniedException", "UnauthorizedOperation"}
COLLECTION_PAGE_SIZE = 30
_PAGING = {
    "events": ("Limit", "NextToken", "NextToken"),
    "lambda": ("MaxItems", "Marker", "NextMarker"),
    "sqs": ("MaxResults", "NextToken", "NextToken"),
    "stepfunctions": ("maxResults", "nextToken", "nextToken"),
    "apigateway": ("limit", "position", "position"),
    "apigatewayv2": ("MaxResults", "NextToken", "NextToken"),
    "elbv2": ("PageSize", "Marker", "NextMarker"),
    "cloudfront": ("MaxItems", "Marker", "NextMarker"),
}
_STRING_LIMIT = {"apigatewayv2", "cloudfront"}


def _read_failure(error):
    status = error.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
    if status == 403 or error.response["Error"]["Code"] in _DENIALS:
        return "denied"
    return "failed"


def _collection_document(service, response):
    return response.get("DistributionList", {}) if service == "cloudfront" else response


class AwsEvidenceRegion:
    def __init__(self, session, output, region, budget, *, endpoint_region=None):
        self.session = session
        self.output = output
        self.region = region
        self.endpoint_region = endpoint_region or region
        self.account = output["source"]["accountId"]
        self.budget = budget
        self.clients = {}
        self.resources = {
            item["nativeId"]: item["id"]
            for item in output["resources"]
            if item["region"] == region
        }
        self.by_id = {
            item["id"]: item for item in output["resources"] if item["region"] == region
        }
        self.queues = {}
        self.fact_ids = {fact["id"] for fact in output["evidence"]}
        self.edge_ids = {edge["id"] for edge in output["relationships"]}

    def _client(self, service):
        if service not in self.clients:
            self.clients[service] = self.session.client(
                service, region_name=self.endpoint_region, config=_CONFIG
            )
        return self.clients[service]

    def gap(self, read, reason, source=None, target=None):
        entry = {"readId": read, "reason": reason}
        if source:
            entry["source"] = source
        if self.scoped_arn(target):
            entry["target"] = target
        self.output["gaps"].append(entry)

    def read(
        self, service, operation, key=None, *, scope=None, paginated=True, **params
    ):
        read_id = (
            f"{self.region}-aws-" + content_digest([service, operation, scope])[:32]
        )
        read = {
            "id": read_id,
            "region": self.region,
            "service": service,
            "source": "provider",
            "operation": "".join(part.title() for part in operation.split("_")),
            "status": "skipped",
        }
        self.output["coverage"].append(read)
        if self.budget["remaining"] < 1 or monotonic() >= self.budget["deadline"]:
            self.gap(read_id, "coverage-limit")
            return read_id, []

        try:
            client = self._client(service)
            if key is None or not paginated:
                self.budget["remaining"] -= 1
                reply = getattr(client, operation)(**params)
                rows = (
                    _collection_document(service, reply).get(key, [])
                    if key
                    else [reply]
                )
            else:
                rows = self._pages(read_id, service, client, operation, key, params)
        except ClientError as error:
            read["status"] = _read_failure(error)
            return read_id, []
        except UnknownEndpointError:
            read["status"] = "unsupported"
            return read_id, []
        except BotoCoreError:
            read["status"] = "failed"
            return read_id, []

        if len(rows) > COLLECTION_PAGE_SIZE:
            self.gap(read_id, "coverage-limit")
        rows = rows[:COLLECTION_PAGE_SIZE]
        read["status"] = "collected" if rows else "empty"
        read["count"] = len(rows)
        return read_id, rows

    def _pages(self, read, service, client, operation, key, params):
        limit_field, input_token, output_token = _PAGING[service]
        request = getattr(client, operation)
        rows = []
        tokens = set()
        while True:
            self.budget["remaining"] -= 1
            limit = COLLECTION_PAGE_SIZE - len(rows)
            parameters = {
                **params,
                limit_field: str(limit) if service in _STRING_LIMIT else limit,
            }
            page = _collection_document(service, request(**parameters))
            rows.extend(page.get(key, []))
            token = page.get(output_token)
            if not token:
                break
            if (
                len(rows) >= COLLECTION_PAGE_SIZE
                or self.budget["remaining"] < 1
                or monotonic() >= self.budget["deadline"]
                or token in tokens
            ):
                self.gap(read, "coverage-limit")
                break
            tokens.add(token)
            params[input_token] = token
        return rows

    def scoped_arn(self, arn):
        if not isinstance(arn, str) or not _ARN.fullmatch(arn):
            return False
        _, _, service, region, account, _ = arn.split(":", 5)
        return account == self.account and (
            region == self.region
            or (
                self.region == "global"
                and service in {"cloudfront", "iam"}
                and not region
            )
        )

    def resource(self, read, native_id, service, kind, *, derived=False):
        if not derived and not self.scoped_arn(native_id):
            self.gap(read, "unresolved-target")
            return None
        if native_id in self.resources:
            return self.resources[native_id]
        identity = resource_id(
            "aws", self.account, self.region, service, kind, native_id
        )
        self.resources[native_id] = identity
        resource = {
            "id": identity,
            "accountId": self.account,
            "region": self.region,
            "service": service,
            "kind": kind,
            "nativeId": native_id,
            "evidence": [self._fact(read, [native_id, kind])],
        }
        self.output["resources"].append(resource)
        self.by_id[identity] = resource
        return identity

    def place(self, read, source, vpc, subnets):
        subnet_ids = sorted(set(subnets))
        placement = {}
        for native_id, kind in [
            (vpc, "vpc"),
            *((subnet, "subnet") for subnet in subnet_ids[:32]),
        ]:
            if not native_id:
                continue
            identity = self.resources.get(native_id)
            if not identity or self.by_id[identity]["kind"] != kind:
                self.gap(read, "unresolved-target", source)
                continue
            parent = self.by_id[identity].get("placement", {}).get("vpc")
            if (
                kind == "subnet"
                and placement.get("vpc")
                and parent
                and placement["vpc"] != parent
            ):
                self.gap(read, "conflicting-evidence", source)
                continue
            self.binding(read, source, identity, "placement", f"{kind}-membership")
            if kind == "vpc":
                placement["vpc"] = identity
            else:
                placement.setdefault("subnets", []).append(identity)
        if len(subnet_ids) > 32:
            self.gap(read, "coverage-limit", source)
        if placement:
            resource = self.by_id[source]
            resource["placement"] = placement
            resource["evidence"].append(self._fact(read, [source, placement]))

    def security_groups(self, source, group_ids):
        known = sorted(
            {
                item
                for item in group_ids
                if isinstance(item, str) and _SECURITY_GROUP.fullmatch(item)
            }
        )
        if not known:
            return
        read, groups = self.read(
            "ec2",
            "describe_security_groups",
            "SecurityGroups",
            scope=source,
            paginated=False,
            GroupIds=known[:COLLECTION_PAGE_SIZE],
        )
        remaining = set(known[:COLLECTION_PAGE_SIZE])
        for group in groups:
            identity = group.get("GroupId")
            if identity not in remaining or group.get("OwnerId") != self.account:
                continue
            remaining.remove(identity)
            target = self.resource(
                read, identity, "ec2", "security-group", derived=True
            )
            self.place(read, target, group.get("VpcId"), [])
            self.binding(
                read, source, target, "configuration", "attached-security-group"
            )
        if remaining:
            self.gap(read, "unresolved-target", source)
        if len(known) > COLLECTION_PAGE_SIZE:
            self.gap(read, "coverage-limit", source)

    def configured_hostname(self, read, source, value):
        if not isinstance(value, str):
            return
        hostname = value.lower().rstrip(".")
        if "." not in hostname or not _CONFIGURED_HOSTNAME.fullmatch(hostname):
            self.gap(read, "unsupported-configuration", source)
            return
        target = self.resource(read, hostname, "dns", "hostname", derived=True)
        self.binding(read, source, target, "configuration", "configured-hostname")

    def _fact(self, read, fields):
        digest = content_digest(fields)
        fact = "f-" + content_digest([read, digest])
        if fact not in self.fact_ids:
            self.fact_ids.add(fact)
            self.output["evidence"].append(
                {"id": fact, "readId": read, "digest": digest}
            )
        return fact

    def target(self, arn):
        if not self.scoped_arn(arn):
            return None, None
        if arn in self.resources:
            return self.resources[arn], None
        parts = arn.split(":")
        if (
            parts[2] == "lambda"
            and len(parts) == 8
            and _NATIVE_KEY.fullmatch(parts[-1])
        ):
            return self.resources.get(":".join(parts[:-1])), parts[-1]
        return None, None

    def binding(
        self,
        read,
        source,
        target,
        kind,
        qualifier,
        settings=None,
        *,
        supporting_evidence=(),
    ):
        identity = relationship_id(source, target, kind, qualifier)
        if identity in self.edge_ids:
            return
        self.edge_ids.add(identity)
        edge = {
            "id": identity,
            "source": source,
            "target": target,
            "kind": kind,
            "qualifier": qualifier,
            "evidence": [
                self._fact(read, [source, target, kind, qualifier, settings]),
                *supporting_evidence,
            ],
        }
        if settings:
            edge["settings"] = settings
        self.output["relationships"].append(edge)

    def join(self, read, source, arn, kind, qualifier, settings=None):
        target, alias = self.target(arn)
        if target is None:
            self.gap(read, "unresolved-target", source, arn)
            return
        if alias:
            settings = {**(settings or {}), "targetQualifier": alias}
            qualifier = f"{qualifier}/to/{alias}"
        self.binding(read, source, target, kind, qualifier, settings)
