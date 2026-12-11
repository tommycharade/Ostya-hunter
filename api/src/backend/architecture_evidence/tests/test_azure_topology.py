from types import SimpleNamespace as Record
from unittest.mock import Mock

import pytest
from architecture_evidence.azure_topology import capture_azure_topology
from architecture_evidence.contract import EvidenceContractError
from azure.core.exceptions import HttpResponseError

SCAN = "00000000-0000-4000-a000-000000000001"
CONNECTION = "00000000-0000-4000-a000-000000000002"
SUBSCRIPTION = "00000000-0000-4000-a000-0000000000ab"
OTHER = "00000000-0000-4000-a000-0000000000cd"


def arm(group, suffix="", subscription=SUBSCRIPTION):
    base = f"/subscriptions/{subscription}/resourceGroups/{group}"
    return f"{base}/providers/{suffix}" if suffix else base


def fixture():
    vnet = arm("Network", "Microsoft.Network/virtualNetworks/shared")
    subnet = Record(id=f"{vnet}/subnets/private")
    target = arm("Apps", "Microsoft.Storage/storageAccounts/fixture")
    gateway = arm("Network", "Microsoft.Network/applicationGateways/ingress")
    pool = Record(id=f"{gateway}/backendAddressPools/web")
    hostname = "fixture.azurewebsites.net"
    pool.backend_addresses = [Record(fqdn=hostname)]
    private = Record(
        id=arm("Network", "Microsoft.Network/privateEndpoints/storage"),
        location="UK South",
        subnet=subnet,
        manual_private_link_service_connections=[],
        private_link_service_connections=[
            Record(
                private_link_service_id=target,
                group_ids=["blob"],
                private_link_service_connection_state=Record(status="Approved"),
            )
        ],
    )
    web = Record(
        id=arm("Apps", "Microsoft.Web/sites/app"),
        kind="app, functionapp",
        location="uksouth",
        default_host_name=hostname,
        virtual_network_subnet_id=subnet.id,
    )
    resource_manager, network, apps = Mock(), Mock(), Mock()
    resource_manager.resource_groups.list.return_value = [
        Record(id=arm("Apps")),
        Record(id=arm("Network")),
    ]
    resource_manager.resources.list.return_value = [
        Record(id=target, type="Microsoft.Storage/storageAccounts", location="ukwest"),
        Record(
            id=arm("Apps", "Microsoft.Storage/storageAccounts/foreign", OTHER),
            type="Microsoft.Storage/storageAccounts",
            location="ukwest",
        ),
    ]
    network.virtual_networks.list_all.return_value = [
        Record(id=vnet, location="uksouth", subnets=[subnet])
    ]
    network.private_endpoints.list_by_subscription.return_value = [private]
    network.application_gateways.list_all.return_value = [
        Record(
            id=gateway,
            location="uksouth",
            gateway_ip_configurations=[Record(subnet=subnet)],
            backend_address_pools=[pool],
            request_routing_rules=[
                Record(
                    id=f"{gateway}/requestRoutingRules/frontend",
                    backend_address_pool=pool,
                )
            ],
        )
    ]
    apps.web_apps.list.return_value = [web]
    return resource_manager, network, apps


def capture(clients, *, groups=None, checks=None):
    connection = Record(
        identity=Record(subscriptions={SUBSCRIPTION: "fixture"}), resource_groups=groups
    )
    return capture_azure_topology(
        connection,
        SCAN,
        CONNECTION,
        SUBSCRIPTION.upper(),
        checks=checks,
        client_factory=lambda *_: clients,
    )


def test_azure_retains_network_scope_and_cross_group_management_scope():
    clients = fixture()
    projection = capture(clients)
    by_kind = {row["kind"]: row for row in projection["resources"]}
    assert projection["source"]["accountId"] == SUBSCRIPTION
    assert all(
        row["nativeId"].islower() and OTHER not in row["nativeId"]
        for row in projection["resources"]
    )
    app, subnet, vnet = (by_kind[key] for key in ("function-app", "subnet", "vnet"))
    assert app["placement"]["subnet"] == subnet["id"]
    assert app["placement"]["vnet"] == vnet["id"]
    assert app["placement"]["resourceGroup"] != subnet["placement"]["resourceGroup"]
    assert app["nativeId"].endswith("/providers/microsoft.web/sites/app")
    assert by_kind["storage-account"]["region"] == "ukwest"
    assert any(
        edge["kind"] == "request" and edge["target"] == app["id"]
        for edge in projection["relationships"]
    )
    assert any(
        edge["qualifier"] == "private-link/blob"
        and edge["target"] == by_kind["storage-account"]["id"]
        for edge in projection["relationships"]
    )
    assert any(gap["reason"] == "unresolved-target" for gap in projection["gaps"])
    for client in clients:
        client.close.assert_called_once()


def test_azure_marks_ambiguous_gateways_and_unavailable_permissions():
    resource_manager, network, apps = fixture()
    original = apps.web_apps.list.return_value[0]
    duplicate = Record(
        **{**vars(original), "id": arm("Apps", "Microsoft.Web/sites/duplicate")}
    )
    apps.web_apps.list.return_value.append(duplicate)
    denial = HttpResponseError(message="fixture denial")
    denial.status_code = 403
    network.private_endpoints.list_by_subscription.side_effect = denial
    projection = capture((resource_manager, network, apps))
    assert not any(edge["kind"] == "request" for edge in projection["relationships"])
    assert any(row["reason"] == "conflicting-evidence" for row in projection["gaps"])
    assert (
        next(
            read
            for read in projection["coverage"]
            if read["operation"] == "ListPrivateEndpoints"
        )["status"]
        == "denied"
    )


def test_azure_checks_only_scope_does_not_open_clients():
    connection = Record(
        identity=Record(subscriptions={SUBSCRIPTION: "fixture"}), resource_groups={}
    )
    untouched = Mock()
    projection = capture_azure_topology(
        connection,
        SCAN,
        CONNECTION,
        SUBSCRIPTION,
        checks=["app_check"],
        client_factory=untouched,
    )
    assert projection["source"]["mode"] == "scoped"
    assert {row["status"] for row in projection["coverage"]} == {"skipped"}
    assert projection["resources"] == []
    untouched.assert_not_called()
    with pytest.raises(EvidenceContractError):
        capture_azure_topology(
            connection, SCAN, CONNECTION, OTHER, client_factory=untouched
        )
