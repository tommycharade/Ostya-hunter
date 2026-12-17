"""Build a complete, stable per-snapshot index. UI selection limits never apply."""

import re
from collections import defaultdict
from functools import lru_cache
from uuid import UUID, uuid5

from api.models import Resource, ResourceScanSummary, WorkloadIndex
from architecture_evidence.contract import content_digest
from botocore.exceptions import UnknownRegionError
from botocore.session import Session
from django.db.models import Q

APPLICATION_TAGS = {"application", "app", "app.kubernetes.io/name"}
ENVIRONMENTS = {
    "production": "Production",
    "prod": "Production",
    "dev": "Development",
    "development": "Development",
    "stage": "Staging",
    "staging": "Staging",
    "test": "Test",
}
DATA_SERVICES = {
    "s3",
    "logs",
    "rds",
    "dynamodb",
    "aurora",
    "redshift",
    "elasticache",
    "opensearch",
    "efs",
    "fsx",
    "documentdb",
    "glue",
    "sqs",
    "kinesis",
    "dax",
    "neptune",
    "es",
    "docdb",
    "timestream",
}


# The architecture collector and the security scanner use different names for
# these AWS services. A matching identifier alone cannot establish the type.
_INVENTORY_TYPES = {
    ("lambda", "function"): ({"lambda", "awslambda"}, "AwsLambdaFunction"),
    ("events", "event-bus"): ({"events", "eventbridge"}, "AwsEventsEventbus"),
    ("apigateway", "rest-api"): ({"apigateway"}, "AwsApiGatewayRestApi"),
    ("apigatewayv2", "http-api"): (
        {"apigatewayv2", "apigateway"},
        "AwsApiGatewayV2Api",
    ),
}


@lru_cache(maxsize=64)
def _partition(region):
    try:
        return Session().get_partition_for_region(region)
    except UnknownRegionError:
        return None


def _inventory_uids(resource, uid):
    yield uid
    api = (resource["service"], resource["kind"])
    if api not in {("apigateway", "rest-api"), ("apigatewayv2", "http-api")}:
        return
    region = resource["region"]
    partition = _partition(region)
    if not partition or not re.fullmatch(r"[a-z0-9]{3,24}", uid):
        return
    prefix = f"arn:{partition}:apigateway:{region}::"
    if api[0] == "apigateway":
        yield f"{prefix}/restapis/{uid}"
    else:
        # The SDK reports ::apis/ while the native HTTP API ARN uses ::/apis/.
        yield f"{prefix}apis/{uid}"
        yield f"{prefix}/apis/{uid}"


def _compatible(resource, record):
    service, kind = resource["service"], resource["kind"]
    if expected := _INVENTORY_TYPES.get((service, kind)):
        services, resource_type = expected
        return record["service"] in services and record["type"] == resource_type
    return record["service"] == service or (
        service == "elbv2" and record["service"] == "elb"
    )


def _resolve(resource, candidates):
    # Never break ties by query order. A conflict also precludes falling
    # back to the previous scan's binding during a partial collection.
    valid = [r for r in candidates if _compatible(resource, r)]
    return valid[0] if len(valid) == 1 else None


def identity(tenant, *parts):
    return str(uuid5(UUID(str(tenant)), content_digest(parts)))


def scope(service, region):
    return "global" if service in {"cloudfront", "iam", "route53"} else region


def _attributes(tags, account):
    labels, environments = {}, set()
    for raw, value in tags:
        if not raw or not value or not value.strip() or len(value) > 256:
            continue
        tag = raw.lower()
        value = value.strip()
        if tag in APPLICATION_TAGS:
            labels["application-" + content_digest([account, tag, value])] = value[:100]
        elif (
            tag == "aws:cloudformation:stack-id"
            and ":stack/" in value
            and f":{account}:" in value
        ):
            labels["stack-" + content_digest([account, value])] = value.split(
                ":stack/"
            )[1].split("/")[0][:100]
        elif tag in {"env", "environment", "stage", "environmentname"}:
            environments.add(ENVIRONMENTS.get(value.lower(), value[:64]))
    env = next(iter(environments)) if len(environments) == 1 else "Unassigned"
    return labels, env


def _network(resource, inventory):
    """Resolve only placement recorded in this account and region at scan time."""
    placement = resource.get("placement", {})

    def resolve(ref, kind):
        target = inventory.get(ref)
        if (
            target
            and target["kind"] == kind
            and target["accountId"] == resource["accountId"]
            and target["region"] == resource["region"]
        ):
            return target
        return None

    vpc = (
        resource
        if resource.get("kind") == "vpc"
        else resolve(placement.get("vpc"), "vpc")
    )
    if not vpc:
        return {}
    network = {"vpc": vpc["nativeId"]}
    refs = list(placement.get("subnets", []))
    if placement.get("subnet"):
        refs.append(placement["subnet"])
    if resource.get("kind") == "subnet":
        refs.append(resource["id"])
    subnets = []
    for ref in dict.fromkeys(refs):
        subnet = resolve(ref, "subnet")
        if not subnet:
            continue
        parent = subnet.get("placement", {})
        if parent.get("vpc", vpc["id"]) != vpc["id"]:
            continue
        zone = parent.get("zone")
        if not zone and len(set(refs)) == 1:
            zone = placement.get("zone")
        subnets.append({"name": subnet["nativeId"], "zone": zone})
    if subnets:
        network["subnets"] = subnets
    elif not refs and placement.get("zone"):
        network["zone"] = placement["zone"]
    return network


def _remember_inventory_key(tenant, node, record):
    # Earlier edits can refer to the inventory-only node even when a new
    # snapshot contains just the routed service.
    key = identity(
        tenant, node["account"], record["service"], node["region"], record["uid"]
    )
    if key != node["key"]:
        node["inventoryKey"] = key


def restore_legacy_bindings(tenant, indexes):
    """Recover missing resource links in memory without re-reading mutable tags."""
    pending = []
    uids = set()
    providers = set()
    for graph in indexes:
        if graph.get("bindingVersion"):
            continue
        for node in graph["nodes"].values():
            if (
                node["resource"]
                or (node["service"], node["kind"]) not in _INVENTORY_TYPES
            ):
                continue
            choices = tuple(_inventory_uids(node, node["native"]))
            pending.append((node, choices))
            uids.update(choices)
            providers.add(node["provider"])
    if not pending:
        return

    # One lookup across all selected versions, with provider and region still
    # part of the exact match (API Gateway ARNs omit the account number).
    inventory = Resource.objects.filter(
        tenant_id=tenant, provider_id__in=providers, uid__in=uids
    ).values("id", "provider_id", "uid", "region", "service", "type")
    records = {(str(r["provider_id"]), r["region"], r["uid"]): r for r in inventory}
    for node, choices in pending:
        matches = [
            r
            for uid in choices
            if (r := records.get((node["provider"], node["region"], uid)))
        ]
        record = _resolve(node, matches)
        if not record:
            if matches:
                node["bindingConflict"] = True
            continue
        node["resource"] = str(record["id"])
        _remember_inventory_key(tenant, node, record)


def merge_inventory_aliases(nodes):
    """Keep the routed identity when a partial scan also lists the SDK row."""
    routed = {
        n["resource"]: n
        for n in nodes.values()
        if n["resource"] and (n["service"], n["kind"]) in _INVENTORY_TYPES
    }
    for key, alias in list(nodes.items()):
        node = routed.get(alias["resource"])
        if not node or key == node["key"]:
            continue
        services, inventory_type = _INVENTORY_TYPES[node["service"], node["kind"]]
        if alias["service"] not in services or alias["kind"] != inventory_type:
            continue
        # Inventory-only rows have no routes. Preserve the observed node's
        # geometry, timestamp and uncertainty, and the latest frozen tags.
        node = node.copy()
        nodes[node["key"]] = node
        routed[alias["resource"]] = node
        if alias["at"] >= node["at"]:
            node["groups"] = sorted(set(node["groups"]) | set(alias["groups"]))
            node["labels"] = node["labels"] | alias["labels"]
            if alias["environment"] != "Unassigned":
                node["environment"] = alias["environment"]
            node["name"] = alias["name"]
        node["inventoryKey"] = key
        del nodes[key]


def _uids(snapshot):
    return {
        r["id"]: list(_inventory_uids(r, r["nativeId"]))
        for r in snapshot.payload["resources"]
    }


def legacy_indexes(tenant, snapshots):
    """Resolve pre-index inventory in bulk without using present-day tags."""
    snapshots = list(snapshots)
    if not snapshots:
        return {}
    uids = {s.pk: _uids(s) for s in snapshots}
    included = defaultdict(set)
    for scan, resource in ResourceScanSummary.objects.filter(
        tenant_id=tenant, scan_id__in={s.scan_id for s in snapshots}
    ).values_list("scan_id", "resource_id"):
        included[scan].add(resource)
    inventory = Resource.objects.filter(
        tenant_id=tenant, provider_id__in={s.scan.provider_id for s in snapshots}
    ).filter(
        Q(pk__in=set().union(*included.values()))
        | Q(
            uid__in={
                uid for ids in uids.values() for group in ids.values() for uid in group
            }
        )
    )
    records, by_uid = {}, defaultdict(set)
    for row in inventory.values(
        "id", "provider_id", "uid", "region", "service", "type", "name"
    ):
        records[row["id"]] = row
        by_uid[(row["provider_id"], row["uid"])].add(row["id"])
    indexes = {}
    for snapshot in snapshots:
        pid = snapshot.scan.provider_id
        ids = {
            rid
            for rid in included[snapshot.scan_id]
            if rid in records and records[rid]["provider_id"] == pid
        }
        for group in uids[snapshot.pk].values():
            for uid in group:
                ids.update(by_uid[pid, uid])
        indexes[snapshot.pk] = _build_index(
            snapshot,
            uids[snapshot.pk],
            (records[rid] for rid in ids),
            defaultdict(list),
        )
    return indexes


def build_index(snapshot, *, capture_tags=False):
    scan, tenant = snapshot.scan, snapshot.tenant_id
    included = ResourceScanSummary.objects.filter(
        tenant_id=tenant, scan_id=scan.pk
    ).values("resource_id")
    uids = _uids(snapshot)
    inventory = Resource.objects.filter(
        tenant_id=tenant, provider_id=scan.provider_id
    ).filter(
        Q(pk__in=included)
        | Q(uid__in={uid for group in uids.values() for uid in group})
    )
    tags = defaultdict(list)
    if capture_tags:
        for pk, key, value in inventory.values_list("id", "tags__key", "tags__value"):
            tags[pk].append((key, value))
    return _build_index(
        snapshot,
        uids,
        inventory.values("id", "uid", "region", "service", "type", "name"),
        tags,
    )


def _build_index(snapshot, uids, inventory, tags):
    scan, payload, tenant = snapshot.scan, snapshot.payload, snapshot.tenant_id
    source = payload["source"]
    account = source["accountId"]
    records, matches = {}, defaultdict(list)
    for item in inventory:
        records[item["id"]] = item
        matches[(item["uid"], scope(item["service"], item["region"]))].append(
            item["id"]
        )

    nodes, ids = {}, {}
    inventory_by_id = {item["id"]: item for item in payload["resources"]}

    def append(uid, region, service, kind, rid=None, resource=None):
        resource = resource or {}
        region = scope(service, region)
        key = identity(tenant, account, service, region, uid)
        if resource:
            ids[resource["id"]] = key
        labels, env = _attributes(tags[rid], account)
        groups = sorted(set(resource.get("workloadGroups", [])) | labels.keys())
        name = records[rid]["name"] if rid else ""
        nodes[key] = {
            "key": key,
            "account": account,
            "provider": str(scan.provider_id),
            "resource": str(rid) if rid else None,
            "native": uid,
            "service": service,
            "region": region,
            "kind": kind,
            "name": (name or uid.split("/")[-1].split(":")[-1])[:160],
            "groups": groups,
            "labels": labels,
            "environment": env,
            "origins": resource.get("originReferences", []),
            "network": _network(resource, inventory_by_id),
            "data": (service in DATA_SERVICES and (service != "s3" or ":s3:::" in uid))
            or (
                service == "cloudwatch" and "loggroup" in kind.lower().replace("_", "")
            ),
            "scan": str(scan.pk),
            "at": (scan.completed_at or snapshot.inserted_at).isoformat(),
        }
        return nodes[key]

    mapped = set()
    for resource in payload["resources"]:
        service = resource["service"]
        region = scope(service, resource["region"])
        choices = [
            pk for uid in uids[resource["id"]] for pk in matches.get((uid, region), ())
        ]
        record = _resolve(resource, (records[pk] for pk in choices))
        rid = record["id"] if record else None
        mapped.update(choices)
        node = append(
            resource["nativeId"],
            resource["region"],
            service,
            resource["kind"],
            rid,
            resource,
        )
        if record and (service, resource["kind"]) in _INVENTORY_TYPES:
            _remember_inventory_key(tenant, node, record)
        elif choices and not rid:
            node["bindingConflict"] = True
    for rid, item in records.items():
        if rid not in mapped:
            append(item["uid"], item["region"], item["service"], item["type"], rid)
    edges = []
    for edge in payload["relationships"]:
        left, right = ids[edge["source"]], ids[edge["target"]]
        settings = edge.get("settings", {})
        if (
            left == right
            or settings.get("state") in {"disabled", "other"}
            or settings.get("weight") == 0
        ):
            continue
        edges.append(
            {
                "source": left,
                "target": right,
                "kind": edge["kind"],
                "label": edge["qualifier"][:90],
            }
        )
    invalid = {g.get("readId") for g in payload["gaps"]}
    statuses = defaultdict(list)
    for c in payload["coverage"]:
        if c["source"] == "provider":
            statuses[(c["service"], scope(c["service"], c["region"]))].append(
                c["status"] in {"collected", "empty"} and c["id"] not in invalid
            )
    return {
        "bindingVersion": 2,
        "nodes": nodes,
        "edges": edges,
        "full": source["mode"] == "full",
        "incomplete": any(
            c["status"] not in {"collected", "empty"} for c in payload["coverage"]
        )
        or bool(payload["gaps"]),
        "verified": [list(key) for key, reads in statuses.items() if all(reads)],
    }


def index_snapshot(snapshot, capture_tags=False):
    if snapshot.payload["source"]["cloud"] != "aws":
        return
    WorkloadIndex.objects.get_or_create(
        tenant_id=snapshot.tenant_id,
        snapshot=snapshot,
        defaults={"graph": lambda: build_index(snapshot, capture_tags=capture_tags)},
    )
