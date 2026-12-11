"""Project only account-owned VPC and subnet facts from the staging graph."""

from collections import defaultdict
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from architecture_evidence.contract import (
    content_digest,
    relationship_id,
    resource_id,
    validate_snapshot,
)

_GRAPH_LIMIT = 4000

# Both endpoints must be owned by the selected AWS account in this exact
# scan's staging database. Cartography can load subnets before their VPCs, so
# an explicit subnet vpc_id can corroborate placement even without an edge.
# Return both candidates on disagreement so the merger can flag the conflict.
_NETWORK_QUERY = """
CALL () {
  MATCH (:AWSAccount {id: $account})-[:RESOURCE]->(v:AWSVpc)
  WHERE v.region IN $regions
  RETURN v.region AS region, 'vpc' AS kind, v.id AS native_id,
         null AS parent, null AS zone
  UNION
  MATCH (owner:AWSAccount {id: $account})-[:RESOURCE]->(s:EC2Subnet)
  WHERE s.region IN $regions
  OPTIONAL MATCH (s)-[:MEMBER_OF_AWS_VPC]->(linked:AWSVpc)<-[:RESOURCE]-(owner)
  WHERE linked.region = s.region
  OPTIONAL MATCH (declared:AWSVpc {id: s.vpc_id})<-[:RESOURCE]-(owner)
  WHERE declared.region = s.region
  UNWIND CASE
    WHEN linked IS NOT NULL AND declared IS NOT NULL AND linked.id <> declared.id
    THEN [linked.id, declared.id]
    ELSE [coalesce(linked.id, declared.id)]
  END AS parent
  RETURN s.region AS region, 'subnet' AS kind, s.id AS native_id,
         parent, s.availability_zone AS zone
}
RETURN region, kind, native_id, parent, zone
ORDER BY region, kind, native_id, parent
LIMIT $limit
"""


@dataclass(frozen=True)
class NetworkGraphRow:
    region: str
    kind: Literal["vpc", "subnet"]
    native_id: str
    parent: str | None = None
    zone: str | None = None


def read_staged_network(session, account, regions):
    records = session.run(
        _NETWORK_QUERY, account=account, regions=regions, limit=_GRAPH_LIMIT + 1
    )
    return [NetworkGraphRow(**record.data()) for record in records]


def merge_graph_placement(snapshot, graph_id, rows, observed_at, *, failed=False):
    """Return a new version without modifying the snapshot the caller supplied."""
    source = snapshot["source"]
    # The attack-path graph is account-wide. A resource-scoped source
    # snapshot must not acquire wider facts through graph ingestion.
    if (
        source["cloud"] != "aws"
        or source["mode"] != "full"
        or "ec2" not in source["services"]
    ):
        return snapshot
    read_prefix = f"cartography-{graph_id}-"
    if any(read["id"].startswith(read_prefix) for read in snapshot["coverage"]):
        return snapshot

    updated = deepcopy(snapshot)
    regions = source["regions"]
    by_region = defaultdict(list)
    for row in rows[:_GRAPH_LIMIT]:
        if not failed and row.region in regions:
            by_region[row.region].append(row)
    all_resources = {item["id"]: item for item in updated["resources"]}
    all_edges = {item["id"]: item for item in updated["relationships"]}
    account = source["accountId"]
    conflicts = {
        gap.get("source")
        for gap in updated["gaps"]
        if gap["reason"] == "conflicting-evidence"
    }

    for region in regions:
        read_id = f"{read_prefix}{region}"
        regional_rows = by_region[region]
        read = {
            "id": read_id,
            "region": region,
            "service": "ec2",
            "source": "cartography",
            "operation": "ProjectNetworkPlacement",
            "status": "failed" if failed else "collected" if regional_rows else "empty",
        }
        if not failed:
            read["count"] = len({(row.kind, row.native_id) for row in regional_rows})
        updated["coverage"].append(read)
        if len(rows) > _GRAPH_LIMIT:
            updated["gaps"].append({"readId": read_id, "reason": "coverage-limit"})
        _merge_region(
            updated,
            account,
            regional_rows,
            read_id,
            all_resources,
            all_edges,
            conflicts,
        )

    updated["resources"] = list(all_resources.values())
    updated["relationships"] = list(all_edges.values())
    if datetime.fromisoformat(observed_at) > datetime.fromisoformat(
        updated["window"]["endedAt"]
    ):
        updated["window"]["endedAt"] = observed_at
    validate_snapshot(updated)
    return updated


def _merge_region(snapshot, account, rows, read, resources, edges, conflicts):
    by_resource = defaultdict(list)
    for row in sorted(
        set(rows),
        key=lambda item: (
            item.kind,
            item.native_id,
            item.parent or "",
            item.zone or "",
        ),
    ):
        identity = resource_id(
            "aws", account, row.region, "ec2", row.kind, row.native_id
        )
        fact_id = "f-" + content_digest([read, identity, row.parent, row.zone])
        snapshot["evidence"].append(
            {
                "id": fact_id,
                "readId": read,
                "digest": content_digest([row.native_id, row.parent, row.zone]),
            }
        )
        resource = resources.setdefault(
            identity,
            {
                "id": identity,
                "accountId": account,
                "region": row.region,
                "service": "ec2",
                "kind": row.kind,
                "nativeId": row.native_id,
                "evidence": [],
                "placement": {},
            },
        )
        resource["evidence"].append(fact_id)
        by_resource[identity].append((row, fact_id))

    for identity, facts in by_resource.items():
        if resources[identity]["kind"] != "subnet":
            continue
        placement = resources[identity].setdefault("placement", {})
        region = resources[identity]["region"]
        parents = {
            resource_id("aws", account, region, "ec2", "vpc", row.parent)
            for row, _ in facts
            if row.parent is not None
        }
        if prior := placement.get("vpc"):
            parents.add(prior)
        if len(parents) > 1 or identity in conflicts:
            placement.pop("vpc", None)
            for parent in parents:
                edges.pop(
                    relationship_id(identity, parent, "placement", "vpc-membership"),
                    None,
                )
            snapshot["gaps"].append(
                {
                    "readId": read,
                    "reason": "conflicting-evidence",
                    "source": identity,
                }
            )
            continue
        if not parents or (parent := next(iter(parents))) not in resources:
            snapshot["gaps"].append(
                {
                    "readId": read,
                    "reason": "unresolved-target",
                    "source": identity,
                }
            )
            continue

        graph_links = [fact for row, fact in facts if row.parent is not None]
        if not graph_links:
            continue

        placement["vpc"] = parent
        zones = {row.zone for row, _ in facts if row.zone}
        if zone := placement.get("zone"):
            zones.add(zone)
        if len(zones) == 1:
            placement["zone"] = next(iter(zones))
        elif len(zones) > 1:
            placement.pop("zone", None)
            snapshot["gaps"].append(
                {
                    "readId": read,
                    "reason": "conflicting-evidence",
                    "source": identity,
                }
            )

        identity_edge = relationship_id(identity, parent, "placement", "vpc-membership")
        edge = edges.setdefault(
            identity_edge,
            {
                "id": identity_edge,
                "source": identity,
                "target": parent,
                "kind": "placement",
                "qualifier": "vpc-membership",
                "evidence": [],
            },
        )
        edge["evidence"].extend(graph_links)
