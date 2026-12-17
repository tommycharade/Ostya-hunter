"""Resolve checkpoints against visible membership at publication time."""

from collections import defaultdict
from datetime import datetime
from itertools import islice

from api.models import WorkloadChange
from architecture_evidence.workloads import (
    apply_snapshot,
    connect_providers,
    load_indexes,
    resolve_groups,
    snapshots,
)

_BATCH_SIZE = 64


def _scan_plan(sources, edits):
    """Plan incremental updates with IDs only, in order of publication."""
    scans = defaultdict(list)
    rows = sources.values_list(
        "inserted_at",
        "scan__provider_id",
        "scan_id",
        "pk",
        "workloadindex__graph__full",
        "workloadindex__graph__incomplete",
    )
    for rank, (stamp, pid, scan, pk, full, incomplete) in enumerate(rows):
        scans[stamp].append((pid, scan, rank, pk, full and not incomplete))

    # A new scan normally extends the current graph. Late or enriched versions
    # replace their own scan and require replay from the last complete baseline.
    versions = defaultdict(dict)
    newest = defaultdict(lambda: -1)
    for stamp in sorted(scans.keys() | edits.keys()):
        steps = []
        for pid, scan, rank, pk, complete in scans[stamp]:
            active = versions[pid]
            append = scan not in active and rank > newest[pid]
            newest[pid] = max(rank, newest[pid])
            active[scan] = rank, pk, complete
            if append:
                steps.append((pid, False, [pk]))
                continue
            selected = []
            for _, version, baseline in sorted(active.values(), reverse=True):
                selected.append(version)
                if baseline:
                    break
            steps.append((pid, True, selected[::-1]))
        yield stamp, steps


def _revisions(tenant, until):
    sources = snapshots(tenant, until)
    edits = defaultdict(list)
    for stamp, command in (
        WorkloadChange.objects.filter(tenant_id=tenant, inserted_at__lte=until)
        .order_by("inserted_at", "pk")
        .values_list("inserted_at", "command")
    ):
        edits[stamp].append(command)

    providers = {}
    commands = []
    plan = _scan_plan(sources, edits)
    while batch := list(islice(plan, _BATCH_SIZE)):
        ids = {pk for _, steps in batch for _, _, selected in steps for pk in selected}
        indexes = load_indexes(tenant, sources, ids)
        for stamp, steps in batch:
            changed = set()
            for pid, reset, selected in steps:
                changed.add(str(pid))
                state = ({}, {}) if reset else providers.get(pid, ({}, {}))
                for pk in selected:
                    state = apply_snapshot(state, pk, indexes[pk])
                providers[pid] = state
            commands.extend(edits.get(stamp, ()))
            nodes, edges = connect_providers(providers)
            groups = resolve_groups(tenant, nodes, edges, commands)
            yield stamp, nodes, groups, changed, edits.get(stamp, ())


def _affects(command, key, members, visible):
    involved = command["key"] == key or command.get("target", {}).get("key") == key
    if not command["changes"]:
        return involved
    return any(
        change["node"] in members or (involved and change["node"] in visible)
        for change in command["changes"]
    )


def _membership(cat, key, at, until):
    """A direct link already has its historical graph. Check only that instant."""
    group = cat.groups[key]
    if at:
        members = group["members"].keys() & cat.allowed
        providers = {cat.nodes[k]["provider"] for k in members}
        changed = (
            snapshots(cat.tenant)
            .filter(inserted_at=at, scan__provider_id__in=providers)
            .exists()
        )
        edits = WorkloadChange.objects.filter(
            tenant_id=cat.tenant, inserted_at=at
        ).values_list("command", flat=True)
        yield at, cat.nodes, members, changed, edits
    elif group.get("bound"):
        # A Vercel project starts with its first authorised database connection.
        members = group["members"].keys() & cat.allowed
        first = min(datetime.fromisoformat(cat.nodes[k]["at"]) for k in members)
        yield first, cat.nodes, members, False, ()
    else:
        for stamp, nodes, groups, changed, edits in _revisions(cat.tenant, until):
            then = groups.get(key)
            members = set()
            if then and then["app"] == group["app"]:
                members = {
                    k for k in then["members"] if nodes[k]["provider"] in cat.visible
                }
            scanned = any(nodes[k]["provider"] in changed for k in members)
            yield stamp, nodes, members, scanned, edits


def membership(cat, key, at, until):
    """Track resource membership only when the visible set changes."""
    times = {}
    intervals = {}
    previous = set()
    for stamp, nodes, members, scanned, edits in _membership(cat, key, at, until):
        resources = {nodes[k]["resource"] for k in members if nodes[k]["resource"]}
        if resources != previous:
            intervals[stamp] = resources
            previous = resources
        if members:
            if scanned:
                times[stamp] = "Architecture scan"
            if not edits:
                continue
            visible = {
                alias
                for k, node in nodes.items()
                if node["provider"] in cat.visible
                for alias in (k, node.get("inventoryKey", k))
            }
            if any(_affects(cmd, key, members, visible) for cmd in edits):
                times[stamp] = "Workload change"
    return times, intervals
