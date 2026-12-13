"""Automatic layout is optional, bounded and bound to the visible structure."""

import json
import os
from datetime import timedelta

from api.db_utils import rls_transaction
from api.exceptions import ConflictException
from api.models import Provider, WorkloadLayout
from architecture_evidence.authorization import may_manage_scan
from architecture_evidence.contract import content_digest
from architecture_evidence.generation import _matches_plan, request_architect
from architecture_evidence.workloads import Catalogue, revision
from celery import shared_task
from config.celery import RLSTask
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import NotFound, PermissionDenied


def allowance(tenant):
    try:
        n = json.loads(os.getenv("OSTYA_WORKLOAD_ARCHITECT_TENANTS", "{}")).get(
            str(tenant)
        )
        return n if type(n) is int and 0 < n <= 10000 else 0
    except (ValueError, AttributeError):
        return 0


def layout_input(cat, key):
    keys = sorted(cat.groups[key]["members"])
    selected = set(keys)
    edges = [
        e for e in cat.edges if e["source"] in selected and e["target"] in selected
    ]
    grouped = len(keys) > 20 or len(edges) > 30
    aliases = {}
    items = {}
    for k in keys:
        node = cat.nodes[k]
        group = f"group:{node['account']}:{node['service']}" if grouped else k
        aliases[k] = group
        items[group] = {
            "service": node["service"],
            "kind": "group" if grouped else node["kind"],
            "globalScope": node["region"] == "global",
        }
    orders = sorted(items)
    routes = sorted(
        {
            (aliases[e["source"]], aliases[e["target"]], e["kind"])
            for e in edges
            if aliases[e["source"]] != aliases[e["target"]]
        }
    )
    if len(orders) > 20 or len(routes) > 30 or len(orders) < 2:
        return None
    ids = {k: f"n{i + 1}" for i, k in enumerate(orders)}
    resources = [dict(id=ids[k], **items[k]) for k in orders]
    relationships = [
        {"id": f"e{i + 1}", "source": ids[a], "target": ids[b], "kind": c}
        for i, (a, b, c) in enumerate(routes)
    ]
    payload = {"resources": resources, "relationships": relationships}
    digest = content_digest(
        [
            "workload-v1",
            orders,
            payload,
            keys,
            sorted(content_digest(e) for e in edges),
            sorted({cat.nodes[k]["provider"] for k in keys}),
        ]
    )
    return {
        "input": payload,
        "digest": digest,
        "keys": orders,
        "selection": {
            "resourceIds": list(ids.values()),
            "relationshipIds": [r["id"] for r in relationships],
        },
    }


def existing_layout(cat, key):
    if key in cat.partial:
        return {"state": "disabled"}
    graph = layout_input(cat, key)
    if not graph:
        return {"state": "standard"}
    job = WorkloadLayout.objects.filter(
        tenant_id=cat.tenant, environment=key, digest=graph["digest"]
    ).first()
    if job:
        if job.state in {
            "queued",
            "running",
        } and job.updated_at < timezone.now() - timedelta(minutes=5):
            return {"state": "failed"}
        return {"state": job.state, **job.presentation}
    return {"state": "eligible" if allowance(cat.tenant) else "disabled"}


def request_layout(cat, key, app, expected, user):
    if key not in cat.groups or cat.groups[key]["app"] != app:
        raise NotFound()
    if key in cat.partial:
        raise PermissionDenied()
    if revision(cat.groups[key], cat.facts) != expected:
        raise ConflictException(
            "Reopen this workload to load the updated architecture."
        )
    current = existing_layout(cat, key)
    if current["state"] != "eligible":
        return current
    tenant = str(cat.tenant)
    if WorkloadLayout.objects.filter(
        tenant_id=tenant, inserted_at__gte=timezone.now() - timedelta(days=1)
    ).count() >= allowance(tenant):
        return {"state": "limited"}
    graph = layout_input(cat, key)
    job, created = WorkloadLayout.objects.get_or_create(
        tenant_id=tenant,
        environment=key,
        digest=graph["digest"],
        defaults={"author_id": user},
    )
    if created:

        def start():
            try:
                generate_workload_layout.delay(tenant_id=tenant, job_id=str(job.pk))
            except Exception:
                with rls_transaction(tenant):
                    WorkloadLayout.objects.filter(
                        tenant_id=tenant, pk=job.pk, state="queued"
                    ).update(state="failed")

        transaction.on_commit(start)
    return {"state": job.state}


def authorised_input(job):
    tenant = job.tenant_id
    if not allowance(tenant) or job.updated_at < timezone.now() - timedelta(minutes=5):
        return None
    providers = list(
        Provider.objects.filter(tenant_id=tenant, connected=True, provider="aws")
    )
    cat = Catalogue(tenant, [p.pk for p in providers])
    key = str(job.environment)
    if key not in cat.groups or key in cat.partial:
        return None
    required = {cat.nodes[k]["provider"] for k in cat.groups[key]["members"]}
    if not all(
        may_manage_scan(tenant, job.author_id, p)
        for p in providers
        if str(p.pk) in required
    ):
        return None
    graph = layout_input(cat, key)
    if graph and graph["digest"] == job.digest:
        return graph
    return None


@shared_task(
    base=RLSTask,
    name="architecture-workload-layout",
    queue="celery",
    soft_time_limit=65,
    time_limit=75,
)
def generate_workload_layout(tenant_id, job_id):
    with rls_transaction(tenant_id):
        jobs = WorkloadLayout.objects.filter(tenant_id=tenant_id, pk=job_id)
        if not jobs.filter(state="queued").update(
            state="running", updated_at=timezone.now()
        ):
            return
        job = jobs.get()
    try:
        with rls_transaction(tenant_id):
            graph = authorised_input(job)
        if graph:
            response, _ = request_architect(graph["input"], suffix="/workload")
            if response and _matches_plan(
                response["plan"], graph["input"], graph["selection"]
            ):
                plan = response["plan"]
                order = [graph["keys"][int(n[1:]) - 1] for n in plan["nodes"]]
                labels = {}
                for caption in plan["connections"]:
                    edge = graph["input"]["relationships"][int(caption["id"][1:]) - 1]
                    a, b = [
                        graph["keys"][int(edge[side][1:]) - 1]
                        for side in ("source", "target")
                    ]
                    labels[f"{a}/{b}/{edge['kind']}"] = caption["caption"]
                with rls_transaction(tenant_id):
                    if authorised_input(job):
                        jobs.filter(state="running").update(
                            state="ready",
                            presentation={
                                "order": order,
                                "direction": plan["direction"],
                                "labels": labels,
                            },
                            updated_at=timezone.now(),
                        )
    finally:
        with rls_transaction(tenant_id):
            jobs.filter(state="running").update(
                state="failed", updated_at=timezone.now()
            )
