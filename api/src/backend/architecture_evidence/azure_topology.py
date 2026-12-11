"""Project Azure management, network and request facts from a scoped connection."""

import re
from collections import defaultdict
from datetime import UTC, datetime
from itertools import islice
from uuid import UUID

from architecture_evidence.contract import (
    EvidenceContractError,
    content_digest,
    relationship_id,
    resource_id,
    validate_snapshot,
)
from azure.core.exceptions import AzureError, HttpResponseError
from azure.mgmt.network import NetworkManagementClient
from azure.mgmt.resource import ResourceManagementClient
from azure.mgmt.web import WebSiteManagementClient

_MAX_RECORDS = 120
_MAX_GROUPS = 12
_MAX_RESOURCES = 1600
_MAX_RELATIONSHIPS = 3200
_MAX_GAPS = 1200
_SLUG = re.compile(r"[a-z0-9._()%-]{1,180}")
_REGION = re.compile(r"[a-z0-9-]{1,40}")
_FQDN = re.compile(r"[a-z0-9.-]{1,255}")
_INVENTORY = {
    "microsoft.storage/storageaccounts": "storage-account",
    "microsoft.keyvault/vaults": "vault",
    "microsoft.servicebus/namespaces": "namespace",
    "microsoft.eventgrid/topics": "topic",
    "microsoft.apimanagement/service": "service",
    "microsoft.compute/virtualmachines": "virtual-machine",
    "microsoft.containerservice/managedclusters": "managed-cluster",
}


def _timestamp():
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def _arm_id(value, subscription):
    if not isinstance(value, str) or len(value) > 1000:
        return None
    parts = value.lower().split("/")
    if (
        len(parts) < 5
        or parts[:4] != ["", "subscriptions", subscription, "resourcegroups"]
        or not all(
            _SLUG.fullmatch(part) and part not in {".", ".."} for part in parts[4:]
        )
    ):
        return None
    if len(parts) > 5 and (
        len(parts) < 9 or len(parts) % 2 != 1 or parts[5] != "providers"
    ):
        return None
    return "/".join(parts)


def _group_id(native):
    return "/".join(native.split("/")[:5])


def _location(value):
    candidate = str(value or "").lower().replace(" ", "")
    return candidate if _REGION.fullmatch(candidate) else "unknown"


class _Subscription:
    def __init__(self, output, allowed_groups):
        self.output = output
        self.subscription = output["source"]["accountId"]
        self.allowed_groups = allowed_groups
        self.nodes = {}
        self.facts = set()
        self.edges = set()

    def read(self, service, operation, call, *, group=None):
        digest = content_digest([service, operation, group])[:32]
        token = f"arm-{digest}"
        read = {
            "id": token,
            "service": service,
            "region": "global",
            "source": "provider",
            "operation": operation,
            "status": "skipped",
        }
        self.output["coverage"].append(read)
        if call is None:
            return token, []
        try:
            items = list(islice(call(), _MAX_RECORDS + 1))
        except HttpResponseError as error:
            read["status"] = "denied" if error.status_code in (401, 403) else "failed"
            return token, []
        except AzureError:
            read["status"] = "failed"
            return token, []
        if len(items) > _MAX_RECORDS:
            self.gap(token, "coverage-limit")
            items = items[:_MAX_RECORDS]
        read["status"] = "collected" if items else "empty"
        read["count"] = len(items)
        return token, items

    def gap(self, read, reason, source=None):
        if len(self.output["gaps"]) >= _MAX_GAPS:
            return
        row = {"readId": read, "reason": reason}
        if source:
            row["source"] = source["id"]
        self.output["gaps"].append(row)

    def _scope(self, value):
        native = _arm_id(value, self.subscription)
        if not native or (
            self.allowed_groups and native.split("/")[4] not in self.allowed_groups
        ):
            return None
        return native

    def _fact(self, read, values):
        digest = content_digest(values)
        identity = "f-" + content_digest([read, digest])
        if identity not in self.facts:
            self.facts.add(identity)
            self.output["evidence"].append(
                {"id": identity, "readId": read, "digest": digest}
            )
        return identity

    def node(self, read, value, service, kind, region):
        native = self._scope(value)
        if not native:
            self.gap(read, "unresolved-target")
            return None
        if native in self.nodes:
            return self.nodes[native]
        if len(self.nodes) >= _MAX_RESOURCES:
            self.gap(read, "coverage-limit")
            return None
        identity = resource_id(
            "azure", self.subscription, region, service, kind, native
        )
        row = {
            "id": identity,
            "accountId": self.subscription,
            "region": region,
            "service": service,
            "kind": kind,
            "nativeId": native,
            "evidence": [self._fact(read, [native, kind, region])],
        }
        self.nodes[native] = row
        self.output["resources"].append(row)
        if kind != "resource-group":
            group = self.nodes.get(_group_id(native))
            if group:
                row["placement"] = {"resourceGroup": group["id"]}
                self.link(
                    read, row, group, "configuration", "resource-group-membership"
                )
            else:
                self.gap(read, "unresolved-target", row)
        return row

    def link(self, read, source, target, kind, qualifier, settings=None):
        identity = relationship_id(source["id"], target["id"], kind, qualifier)
        if identity in self.edges:
            return
        if len(self.edges) >= _MAX_RELATIONSHIPS:
            self.gap(read, "coverage-limit", source)
            return
        self.edges.add(identity)
        edge = {
            "id": identity,
            "source": source["id"],
            "target": target["id"],
            "kind": kind,
            "qualifier": qualifier,
            "evidence": [
                self._fact(
                    read, [source["id"], target["id"], kind, qualifier, settings]
                )
            ],
        }
        if settings:
            edge["settings"] = settings
        self.output["relationships"].append(edge)

    def target(self, native):
        return self.nodes.get(self._scope(native))

    def subnet(self, read, source, value):
        if not value:
            return
        parent = self.target(value)
        if (
            not parent
            or parent["kind"] != "subnet"
            or source["region"] != parent["region"]
        ):
            self.gap(read, "unresolved-target", source)
            return
        place = source.setdefault("placement", {})
        place["subnet"] = parent["id"]
        if vnet := parent.get("placement", {}).get("vnet"):
            place["vnet"] = vnet
        self.link(read, source, parent, "placement", "subnet-integration")


def _read_rows(scope, service, operation, whole, partial, groups, *, skip=False):
    if skip:
        yield scope.read(service, operation, None)
    elif groups:
        for group in groups:
            yield scope.read(service, operation, lambda: partial(group), group=group)
    else:
        yield scope.read(service, operation, whole)


def _network(scope, read, rows):
    for row in rows:
        region = _location(row.location)
        network = scope.node(read, row.id, "microsoft.network", "vnet", region)
        if not network:
            continue
        for item in (row.subnets or [])[:_MAX_RECORDS]:
            subnet = scope.node(read, item.id, "microsoft.network", "subnet", region)
            if subnet:
                subnet.setdefault("placement", {})["vnet"] = network["id"]
                scope.link(read, subnet, network, "placement", "vnet-membership")
        if len(row.subnets or []) > _MAX_RECORDS:
            scope.gap(read, "coverage-limit", network)


def _webapps(scope, read, rows, hosts):
    for row in rows:
        tags = {item.strip() for item in (row.kind or "").lower().split(",")}
        kind = "function-app" if "functionapp" in tags else "web-app"
        app = scope.node(read, row.id, "microsoft.web", kind, _location(row.location))
        if not app:
            continue
        domain = (row.default_host_name or "").lower().rstrip(".")
        if _FQDN.fullmatch(domain):
            hosts[domain].append(app)
        subnet = getattr(row, "virtual_network_subnet_id", None)
        scope.subnet(read, app, subnet)


def _private_endpoints(scope, read, rows):
    for row in rows:
        node = scope.node(
            read,
            row.id,
            "microsoft.network",
            "private-endpoint",
            _location(row.location),
        )
        if not node:
            continue
        scope.subnet(read, node, getattr(row.subnet, "id", None))
        connections = [
            *(row.private_link_service_connections or []),
            *(row.manual_private_link_service_connections or []),
        ]
        for binding in connections[:_MAX_RECORDS]:
            target = scope.target(binding.private_link_service_id)
            if target is None:
                scope.gap(read, "unresolved-target", node)
                continue
            state = getattr(
                binding.private_link_service_connection_state, "status", None
            )
            groups = sorted(
                {
                    item.lower()
                    for item in (binding.group_ids or [])
                    if _SLUG.fullmatch(item.lower())
                }
            )
            qualifier = "private-link/" + ("+".join(groups) if groups else "service")
            scope.link(
                read,
                node,
                target,
                "configuration",
                qualifier,
                {
                    "state": "enabled"
                    if state == "Approved"
                    else "disabled"
                    if state in {"Rejected", "Disconnected"}
                    else "other",
                },
            )
        if len(connections) > _MAX_RECORDS:
            scope.gap(read, "coverage-limit", node)


def _gateway_routes(scope, read, rows, hosts):
    for row in rows:
        gateway = scope.node(
            read,
            row.id,
            "microsoft.network",
            "application-gateway",
            _location(row.location),
        )
        if not gateway:
            continue
        scopes = [
            getattr(item.subnet, "id", None)
            for item in row.gateway_ip_configurations or []
        ]
        if len(set(scopes)) == 1:
            scope.subnet(read, gateway, scopes[0])
        pools = {
            _arm_id(pool.id, scope.subscription): pool.backend_addresses
            for pool in row.backend_address_pools or []
        }
        for rule in (row.request_routing_rules or [])[:_MAX_RECORDS]:
            pool = _arm_id(
                getattr(rule.backend_address_pool, "id", None), scope.subscription
            )
            if not pool or not pools.get(pool):
                scope.gap(read, "unsupported-configuration", gateway)
                continue
            for index, address in enumerate(pools[pool][:_MAX_RECORDS]):
                host = (address.fqdn or "").lower().rstrip(".")
                candidates = hosts.get(host, [])
                if len(candidates) != 1:
                    scope.gap(
                        read,
                        "conflicting-evidence" if candidates else "unresolved-target",
                        gateway,
                    )
                    continue
                scope.link(
                    read,
                    gateway,
                    candidates[0],
                    "request",
                    f"gateway-rule/{content_digest([rule.id, pool, index])[:24]}",
                )
            if len(pools[pool]) > _MAX_RECORDS:
                scope.gap(read, "coverage-limit", gateway)
        if len(row.request_routing_rules or []) > _MAX_RECORDS:
            scope.gap(read, "coverage-limit", gateway)


def _clients(provider, subscription):
    options = {
        "credential": provider.session,
        "subscription_id": subscription,
        "base_url": provider.region_config.base_url,
        "credential_scopes": provider.region_config.credential_scopes,
        "connection_timeout": 4,
        "read_timeout": 7,
        "retry_total": 0,
    }
    return (
        ResourceManagementClient(**options),
        NetworkManagementClient(**options),
        WebSiteManagementClient(**options),
    )


def capture_azure_topology(
    provider, scan, connection, subscription, *, checks=None, client_factory=_clients
):
    owner = str(UUID(subscription))
    if owner not in {key.lower() for key in provider.identity.subscriptions}:
        raise EvidenceContractError(
            "Subscription is outside the selected Azure connection."
        )
    configured_groups = provider.resource_groups or {}
    selected_groups = (
        (configured_groups.get(subscription) or configured_groups.get(owner) or [])
        if configured_groups
        else []
    )
    scoped = bool(configured_groups or checks)
    output = {
        "schemaVersion": 1,
        "source": {
            "scanId": str(scan),
            "connectionId": str(connection),
            "cloud": "azure",
            "accountId": owner,
            "mode": "scoped" if scoped else "full",
            "regions": ["global"],
            "services": [
                "arm",
                "microsoft.network",
                "microsoft.web",
                *sorted({key.split("/")[0] for key in _INVENTORY}),
            ],
            "checks": sorted(set(checks or [])),
        },
        "window": {"startedAt": _timestamp(), "endedAt": None},
        "coverage": [],
        "resources": [],
        "relationships": [],
        "evidence": [],
        "gaps": [],
    }
    groups = sorted({name.lower() for name in selected_groups})
    scope = _Subscription(output, set(groups[:_MAX_GROUPS]))
    if len(groups) > _MAX_GROUPS:
        read, _ = scope.read("arm", "SelectResourceGroups", None)
        scope.gap(read, "coverage-limit")
    skip = bool(checks or (configured_groups and not selected_groups))
    if not skip:
        arm, network, web = client_factory(provider, owner)
        try:
            _collect(scope, arm, network, web, groups[:_MAX_GROUPS])
        finally:
            for client in (arm, network, web):
                client.close()
    else:
        for service, operation in (
            ("arm", "ListResources"),
            ("microsoft.network", "ListVirtualNetworks"),
            ("microsoft.web", "ListWebApps"),
        ):
            scope.read(service, operation, None)
    output["source"]["regions"] = sorted(
        {"global", *(node["region"] for node in output["resources"])}
    )
    output["window"]["endedAt"] = _timestamp()
    validate_snapshot(output)
    return output


def _collect(scope, arm, network, web, groups):
    srv = "microsoft.network"
    for read, rows in _read_rows(
        scope,
        "arm",
        "ListResourceGroups",
        arm.resource_groups.list,
        lambda group: [arm.resource_groups.get(group)],
        groups,
    ):
        for row in rows:
            scope.node(read, row.id, "arm", "resource-group", "global")
    for read, rows in _read_rows(
        scope,
        "arm",
        "ListResources",
        arm.resources.list,
        arm.resources.list_by_resource_group,
        groups,
    ):
        for row in rows:
            key = row.type.lower()
            if kind := _INVENTORY.get(key):
                scope.node(
                    read, row.id, key.split("/")[0], kind, _location(row.location)
                )
    for read, rows in _read_rows(
        scope,
        srv,
        "ListVirtualNetworks",
        network.virtual_networks.list_all,
        network.virtual_networks.list,
        groups,
    ):
        _network(scope, read, rows)
    hosts = defaultdict(list)
    for read, rows in _read_rows(
        scope,
        "microsoft.web",
        "ListWebApps",
        web.web_apps.list,
        web.web_apps.list_by_resource_group,
        groups,
    ):
        _webapps(scope, read, rows, hosts)
    for read, rows in _read_rows(
        scope,
        srv,
        "ListPrivateEndpoints",
        network.private_endpoints.list_by_subscription,
        network.private_endpoints.list,
        groups,
    ):
        _private_endpoints(scope, read, rows)
    for read, rows in _read_rows(
        scope,
        srv,
        "ListApplicationGateways",
        network.application_gateways.list_all,
        network.application_gateways.list,
        groups,
    ):
        _gateway_routes(scope, read, rows, hosts)
