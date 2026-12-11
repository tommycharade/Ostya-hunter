from architecture_evidence.cartography_network import (
    NetworkGraphRow,
    merge_graph_placement,
)
from architecture_evidence.contract import resource_id

ACCOUNT = "000000000000"
REGION = "eu-west-2"
STAMP = "2026-12-10T11:03:00Z"


def evidence():
    return {
        "schemaVersion": 1,
        "source": {
            "scanId": "00000000-0000-4000-a000-000000000001",
            "connectionId": "00000000-0000-4000-a000-000000000002",
            "cloud": "aws",
            "accountId": ACCOUNT,
            "mode": "full",
            "regions": [REGION],
            "services": ["ec2"],
            "checks": [],
        },
        "window": {
            "startedAt": "2026-12-10T11:00:00Z",
            "endedAt": "2026-12-10T11:01:00Z",
        },
        "coverage": [
            {
                "id": "direct-subnets",
                "region": REGION,
                "service": "ec2",
                "source": "provider",
                "operation": "DescribeSubnets",
                "status": "denied",
            }
        ],
        "resources": [],
        "relationships": [],
        "evidence": [],
        "gaps": [],
    }


def test_graph_adds_a_version_and_preserves_the_initial_coverage():
    first = evidence()
    rows = [
        NetworkGraphRow(REGION, "vpc", "vpc-a"),
        NetworkGraphRow(REGION, "subnet", "subnet-a", "vpc-a", "eu-west-2a"),
    ]
    graph = merge_graph_placement(first, "graph-1", rows, STAMP)
    assert first["resources"] == []
    assert graph["coverage"][0]["status"] == "denied"
    assert graph["coverage"][1]["source"] == "cartography"
    assert graph["window"]["endedAt"] == STAMP
    assert graph["relationships"][0]["target"] == resource_id(
        "aws", ACCOUNT, REGION, "ec2", "vpc", "vpc-a"
    )
    assert merge_graph_placement(graph, "graph-1", rows, STAMP) == graph


def test_conflicting_vpcs_remove_an_ambiguous_edge_from_the_new_version():
    initial = merge_graph_placement(
        evidence(),
        "graph-1",
        [
            NetworkGraphRow(REGION, "vpc", "vpc-a"),
            NetworkGraphRow(REGION, "subnet", "subnet-a", "vpc-a", "eu-west-2a"),
        ],
        STAMP,
    )
    revised = merge_graph_placement(
        initial,
        "graph-2",
        [
            NetworkGraphRow(REGION, "vpc", "vpc-b"),
            NetworkGraphRow(REGION, "subnet", "subnet-a", "vpc-b", "eu-west-2a"),
        ],
        STAMP,
    )
    assert len(initial["relationships"]) == 1
    assert revised["relationships"] == []
    assert revised["gaps"][-1]["reason"] == "conflicting-evidence"


def test_failed_graph_read_preserves_the_previous_network():
    first = evidence()
    result = merge_graph_placement(first, "graph-unavailable", [], STAMP, failed=True)
    assert result["coverage"][-1]["status"] == "failed"
    assert result["resources"] == []
