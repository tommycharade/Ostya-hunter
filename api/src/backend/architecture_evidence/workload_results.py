"""Project only authorised evidence. Never return raw check or discovery payloads."""

from bisect import bisect_right
from collections import defaultdict
from datetime import timedelta

from api.models import (
    DiscoveryRun,
    ResourceFindingMapping,
    StateChoices,
)
from architecture_evidence.contract import content_digest
from architecture_evidence.workload_history import membership
from architecture_evidence.workloads import revision
from django.db.models import F
from django.db.models.functions import Greatest
from django.utils import timezone
from rest_framework.exceptions import NotFound


def discovery_runs(tenant, resources, *, discovery_read):
    if not discovery_read:
        return DiscoveryRun.objects.none()
    return DiscoveryRun.objects.filter(
        tenant_id=tenant,
        source__tenant_id=tenant,
        source__resource__tenant_id=tenant,
        source__resource_id__in=resources,
        finished__isnull=False,
    ).exclude(intent="validate")


def security_findings(tenant, resources):
    return ResourceFindingMapping.objects.filter(
        tenant_id=tenant,
        resource_id__in=resources,
        resource__tenant_id=tenant,
        finding__scan__provider_id=F("resource__provider_id"),
        finding__tenant_id=tenant,
        finding__scan__state=StateChoices.COMPLETED,
        finding__scan__tenant_id=tenant,
        finding__scan__completed_at__isnull=False,
    )


def results(tenant, nodes, at=None, *, discovery_read=False):
    by_id = {node["resource"]: node for node in nodes if node["resource"]}
    tables = defaultdict(list)
    for node in nodes:
        if node.get("discoverySource"):
            tables[node["discoverySource"]].append(node)
        node.update(findings=[], assessed=None, inspections=[], securityGap=True)
    if not by_id:
        return
    findings = security_findings(tenant, by_id)
    runs = discovery_runs(tenant, by_id, discovery_read=discovery_read)
    if at:
        findings = findings.filter(
            finding__scan__completed_at__lte=at, finding__inserted_at__lte=at
        )
        runs = runs.filter(finished__lte=at)
    fields = [
        "resource_id",
        "finding__scan__provider_id",
        "finding__uid",
        "finding__check_id",
        "finding_id",
        "finding__status",
        "finding__severity",
        "finding__scan__completed_at",
        "finding__muted",
        "finding__muted_at",
        "finding__check_metadata__checktitle",
    ]
    attempts_by_check = {}
    for rid, uid, check, date in (
        findings.exclude(finding__status__in=["PASS", "FAIL"])
        .order_by(
            "resource_id",
            "finding__uid",
            "finding__check_id",
            "-finding__scan__completed_at",
        )
        .distinct("resource_id", "finding__uid", "finding__check_id")
        .values_list(
            "resource_id",
            "finding__uid",
            "finding__check_id",
            "finding__scan__completed_at",
        )
    ):
        attempts_by_check[(rid, uid, check)] = date
    latest = (
        findings.filter(finding__status__in=["PASS", "FAIL"])
        .order_by(
            "resource_id",
            "finding__uid",
            "finding__check_id",
            "-finding__scan__completed_at",
            "-finding_id",
        )
        .distinct("resource_id", "finding__uid", "finding__check_id")
    )
    for (
        rid,
        pid,
        uid,
        check,
        pk,
        status,
        severity,
        when,
        muted,
        muted_at,
        title,
    ) in latest.values_list(*fields).iterator():
        node = by_id[str(rid)]
        if not when:
            continue
        if attempts_by_check.get((rid, uid, check), when) <= when:
            attempts_by_check.pop((rid, uid, check), None)
        node["securityGap"] = False
        node["assessed"] = max(node["assessed"] or "", when.isoformat())
        if status == "FAIL":
            node["findings"].append(
                {
                    "key": content_digest([str(pid), uid, check]),
                    "id": str(pk),
                    "check": check,
                    "title": title if isinstance(title, str) and title else check,
                    "severity": severity,
                    "at": when.isoformat(),
                    "muted": muted and not (at and muted_at and muted_at > at),
                }
            )
    for rid, _, _ in attempts_by_check:
        by_id[str(rid)]["securityGap"] = True
    # Distinct scopes can overlap. Keep their observations separate, including
    # an incomplete latest attempt and its last verified predecessor.
    attempts = set()
    available = set()
    for row in (
        runs.order_by("-finished", "-id")
        .values(
            "id",
            "source_id",
            "target",
            "source__scope",
            "context__start",
            "context__end",
            "source__resource_id",
            "state",
            "summary",
            "coverage",
            "finished",
            "policy__settings",
            "intent",
        )
        .iterator()
    ):
        settings = row["policy__settings"] or {}
        scope = row["source__scope"]
        trace = (
            row["source_id"],
            row["target"],
            settings.get("hours"),
            settings.get("until"),
            row["intent"],
        )
        if trace in available:
            continue
        valid = row["state"] == "COMPLETED" and row["coverage"] in ("FULL", "SAMPLED")
        if valid:
            available.add(trace)
        elif trace in attempts:
            continue
        data = row["summary"]
        timestamp = row["finished"]
        is_table = scope.get("kind") == "supabase"
        targets = (
            tables[str(row["source_id"])]
            if is_table
            else [by_id[str(row["source__resource_id"])]]
        )
        for node in targets:
            node["data"] = True
            node["inspections"].append(
                {
                    **(
                        {"columns": data["columns"]}
                        if is_table
                        and row["state"] == "COMPLETED"
                        and "columns" in data
                        else {}
                    ),
                    "source": str(row["source_id"]),
                    "run": str(row["id"]),
                    "label": scope.get("label", "Approved source"),
                    "selection": scope.get("selection", "Selected scope"),
                    "hours": settings.get("hours")
                    if scope.get("kind") == "logs"
                    else None,
                    "windowStart": row["context__start"],
                    "windowEnd": row["context__end"],
                    "coverage": row["coverage"],
                    "state": row["state"],
                    "at": timestamp.isoformat(),
                    "stale": timestamp < (at or timezone.now()) - timedelta(days=1),
                    "previous": trace in attempts,
                    "selected": data.get("selected", 0),
                    "categories": sorted(data.get("matches", {}))
                    if row["state"] == "COMPLETED"
                    else [],
                    "rule": settings.get("rule"),
                }
            )
        attempts.add(trace)


def history(cat, key, at, *, discovery_read=False):
    until = at or timezone.now()
    times, intervals = membership(cat, key, at, until)
    boundaries = list(intervals)
    resources = set().union(*intervals.values())

    def record(stamp, resource, reason):
        if stamp > until:
            return
        index = bisect_right(boundaries, stamp) - 1
        if index >= 0 and str(resource) in intervals[boundaries[index]]:
            times.setdefault(stamp, reason)

    if resources and not (at and times):
        checks = (
            security_findings(cat.tenant, resources)
            .annotate(
                published=Greatest(
                    "finding__scan__completed_at", "finding__inserted_at"
                )
            )
            .filter(published__range=(boundaries[0], until))
        )
        for stamp, resource in checks.values_list(
            "published", "resource_id"
        ).distinct():
            record(stamp, resource, "Security checks")
        if discovery_read:
            runs = discovery_runs(cat.tenant, resources, discovery_read=True).filter(
                finished__range=(boundaries[0], until)
            )
            for stamp, resource, source, kind in runs.values_list(
                "finished", "source__resource_id", "source_id", "source__scope__kind"
            ):
                if kind == "supabase":
                    link = cat.database_sources.get(str(source))
                    if not link or link[0] > stamp:
                        continue
                record(stamp, resource, "Data Discovery")
            for stamp, resource in cat.database_sources.values():
                record(stamp, resource, "Database connection")
    return [
        {"at": time.isoformat(), "reason": times[time]}
        for time in sorted(times, reverse=True)
    ]


def public_node(cat, key):
    node = cat.nodes[key]
    allowed = (
        "key",
        "discoverySource",
        "discoveryAsset",
        "service",
        "name",
        "account",
        "resource",
        "kind",
        "scan",
        "region",
        "network",
        "data",
        "at",
        "uncertain",
    )
    return {field: node[field] for field in allowed if field in node}


def projection(
    cat,
    manager,
    at=None,
    app=None,
    env=None,
    resource=None,
    overview=None,
    *,
    discovery_read=False,
):
    wanted = {}
    for key, g in cat.groups.items():
        if app and g["app"] != app:
            continue
        keys = g["members"].keys() & cat.allowed
        if resource and not any(cat.nodes[k]["resource"] == resource for k in keys):
            continue
        wanted[key] = keys
    if app and not wanted:
        raise NotFound()
    if app and not env:
        env = min(
            wanted,
            key=lambda k: (
                cat.groups[k]["title"] != "Production",
                cat.groups[k]["title"],
                k,
            ),
        )
    if env and env not in wanted:
        raise NotFound()
    rows = {k: public_node(cat, k) for keys in wanted.values() for k in keys}
    results(cat.tenant, list(rows.values()), at, discovery_read=discovery_read)
    apps = {}
    identified = defaultdict(set)
    possible = defaultdict(set)
    for key, keys in wanted.items():
        g = cat.groups[key]
        partial = key in cat.partial
        title = "Partial workload" if partial else g["name"]
        entry = apps.setdefault(
            g["app"], {"id": g["app"], "name": title, "environments": []}
        )
        confirmed, suggested = set(), set()
        for k in keys:
            (confirmed if g["members"][k] == "confirmed" else suggested).update(
                f["key"] for f in rows[k]["findings"] if not f["muted"]
            )
        identified[g["app"]].update(confirmed)
        possible[g["app"]].update(suggested)
        summary = {
            "key": key,
            "title": "Visible environment" if partial else g["title"],
            "reason": "Partial view" if partial else g["reason"],
            "confirmed": sum(g["members"][k] == "confirmed" for k in keys),
            "suggested": sum(g["members"][k] == "suggested" for k in keys),
            "issues": len(confirmed),
            "possible": len(suggested - confirmed),
            "partial": partial,
            "uncertain": sum(bool(rows[k].get("uncertain")) for k in keys),
            "unassessed": sum(rows[k]["securityGap"] for k in keys),
            "editable": bool(manager and not partial and not at and not g.get("bound")),
            "revision": None
            if partial or g.get("bound")
            else g.get("base_revision") or revision(g, cat.facts),
            "updated": max(rows[k]["at"] for k in keys),
            "review": 0 if partial else len(g["review"]),
            "match": next(
                (
                    g["members"][k]
                    for k in keys
                    if resource and rows[k]["resource"] == resource
                ),
                None,
            ),
        }
        entry["environments"].append(summary)
        if key != env:
            continue
        nodes = []
        for k in sorted(keys):
            other = [
                {
                    "app": cat.groups[o]["app"],
                    "key": o,
                    "name": cat.groups[o]["name"]
                    if o not in cat.partial
                    else "Partial workload",
                    "title": "Visible environment"
                    if o in cat.partial
                    else cat.groups[o]["title"],
                    "status": cat.groups[o]["members"][k],
                }
                for o in sorted(cat.memberships[k] - {key})
            ]
            nodes.append(
                dict(
                    **rows[k],
                    membership=g["members"][k],
                    other=other,
                    review=None if partial else g["review"].get(k),
                )
            )
        edges = [e for e in cat.edges if e["source"] in keys and e["target"] in keys]
        revisions = history(cat, key, at, discovery_read=discovery_read)
        if at and at.isoformat() not in {h["at"] for h in revisions}:
            raise NotFound()
        entry["view"] = dict(
            **summary,
            discoveryRead=discovery_read,
            nodes=nodes,
            edges=edges,
            at=at.isoformat() if at else None,
            history=revisions if not at else [],
        )
    if overview is not None:
        definite = set().union(*identified.values())
        tentative = set().union(*possible.values())
        overview.update(
            issues=len(definite),
            possible=len(tentative - definite),
            unassessed=sum(row["securityGap"] for row in rows.values()),
        )
    for app_id, entry in apps.items():
        entry["totals"] = {
            "issues": len(identified[app_id]),
            "possible": len(possible[app_id] - identified[app_id]),
        }
        entry["environments"].sort(
            key=lambda e: (e["title"] != "Production", e["title"])
        )
    return sorted(apps.values(), key=lambda a: (a["name"].lower(), a["id"]))
