"""Build a complete, stable per-snapshot index. UI selection limits never apply."""

from collections import defaultdict
from uuid import UUID, uuid5

from api.models import Resource, ResourceScanSummary, WorkloadIndex
from architecture_evidence.contract import content_digest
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


def build_index(snapshot, *, capture_tags=False):
    scan, payload, tenant = snapshot.scan, snapshot.payload, snapshot.tenant_id
    source = payload["source"]
    account = source["accountId"]
    included = ResourceScanSummary.objects.filter(
        tenant_id=tenant, scan_id=scan.pk
    ).values("resource_id")
    inventory = Resource.objects.filter(
        tenant_id=tenant, provider_id=scan.provider_id
    ).filter(
        Q(pk__in=included) | Q(uid__in=[n["nativeId"] for n in payload["resources"]])
    )
    records, matches = {}, defaultdict(list)
    for item in inventory.values("id", "uid", "region", "service", "type", "name"):
        records[item["id"]] = item
        matches[(item["uid"], scope(item["service"], item["region"]))].append(
            item["id"]
        )
    tags = defaultdict(list)
    if capture_tags:
        for pk, key, value in inventory.values_list("id", "tags__key", "tags__value"):
            tags[pk].append((key, value))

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

    mapped = set()
    for resource in payload["resources"]:
        service = resource["service"]
        choices = matches[(resource["nativeId"], scope(service, resource["region"]))]
        valid = [
            pk
            for pk in choices
            if records[pk]["service"]
            in {service, {"elbv2": "elb", "apigatewayv2": "apigateway"}.get(service)}
        ]
        rid = valid[0] if len(valid) == 1 else None
        mapped.update(choices)
        append(
            resource["nativeId"],
            resource["region"],
            service,
            resource["kind"],
            rid,
            resource,
        )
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
