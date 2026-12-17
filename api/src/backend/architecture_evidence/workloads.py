"""Reconstruct deployment membership from frozen observations and editor decisions."""

from collections import defaultdict
from uuid import uuid4

from api.exceptions import ConflictException
from api.models import ArchitectureSnapshot, StateChoices, WorkloadChange, WorkloadIndex
from architecture_evidence.contract import content_digest
from architecture_evidence.workload_index import (
    identity,
    legacy_indexes,
    merge_inventory_aliases,
    restore_legacy_bindings,
)
from django.db.models import F
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

ROUTES = {"request", "event", "failure", "observed"}


def snapshots(tenant, at=None):
    sources = ArchitectureSnapshot.objects.filter(
        tenant_id=tenant,
        scan__tenant_id=tenant,
        scan__provider__provider="aws",
        scan__state=StateChoices.COMPLETED,
    )
    if at:
        sources = sources.filter(inserted_at__lte=at)
    return sources.order_by(
        F("scan__completed_at").asc(nulls_first=True), "inserted_at", "pk"
    )


def source_graph(tenant, at=None):
    """Only read earlier indexes where a partial collection needs a previous baseline."""
    sources = snapshots(tenant, at).reverse()
    # One version of each scan. A graph enrichment replaces its own snapshot.
    chosen = defaultdict(list)
    seen = set()
    complete = set()
    for pk, pid, sid, mode, incomplete in sources.values_list(
        "pk",
        "scan__provider_id",
        "scan_id",
        "payload__source__mode",
        "workloadindex__graph__incomplete",
    ):
        if sid in seen or pid in complete:
            continue
        seen.add(sid)
        chosen[pid].append(pk)
        if mode == "full" and incomplete is False:
            complete.add(pid)
    selected = [pk for items in chosen.values() for pk in items]
    indexes = load_indexes(tenant, sources, selected)
    providers = {}
    for pid, items in chosen.items():
        state = {}, {}
        for pk in reversed(items):
            state = apply_snapshot(state, pk, indexes[pk])
        providers[pid] = state
    return connect_providers(providers)


def load_indexes(tenant, sources, selected):
    """Fetch frozen indexes in bulk, including any pre-index evidence."""
    indexes = dict(
        WorkloadIndex.objects.filter(
            tenant_id=tenant, snapshot_id__in=selected
        ).values_list("snapshot_id", "graph")
    )
    restore_legacy_bindings(tenant, indexes.values())
    missing = sources.filter(pk__in=set(selected) - indexes.keys()).select_related(
        "scan"
    )
    indexes.update(legacy_indexes(tenant, missing))
    return indexes


def apply_snapshot(state, pk, graph):
    """Fold one frozen version into its provider without modifying the index."""
    local, links = state
    if graph["full"]:
        if not graph["incomplete"]:
            local, links = {}, {}
        else:
            verified = {tuple(s) for s in graph["verified"]}
            for k, node in list(local.items()):
                if (
                    node["service"],
                    node["region"],
                ) in verified and k not in graph["nodes"]:
                    del local[k]
                else:
                    local[k] = dict(node, uncertain=True)
            # Only retain a previously verified route across a collection gap.
            links = {
                d: e
                for d, e in links.items()
                if e["source"] in local
                and e["target"] in local
                and e["source"] not in graph["nodes"]
            }
    else:
        # A scoped update replaces the routes from each observed origin.
        links = {d: e for d, e in links.items() if e["source"] not in graph["nodes"]}
    for key, observed in graph["nodes"].items():
        node = observed.copy()
        old = local.get(key)
        if old and (not graph["full"] or graph["incomplete"]):
            if not node["groups"]:
                node.update(groups=old["groups"], labels=old["labels"])
            if node["environment"] == "Unassigned":
                node["environment"] = old["environment"]
            if not node["resource"] and not node.get("bindingConflict"):
                node["resource"] = old["resource"]
        node["snapshot"] = str(pk)
        local[key] = node
    for edge in graph["edges"]:
        links[content_digest(edge)] = edge
    return local, links


def connect_providers(providers):
    nodes, edges = {}, {}
    for pid in sorted(providers):
        local, links = providers[pid]
        # Alias resolution is a property of this view, not the next scan's baseline.
        local = local.copy()
        merge_inventory_aliases(local)
        nodes.update(local)
        edges.update(links)
    # A configured CloudFront origin and a bucket recorded by its owning
    # account are independent facts. Refuse aliases, conflicts and stale owners.
    owners = defaultdict(list)
    for k, n in nodes.items():
        if (
            n["service"] == "s3"
            and n["native"].startswith("arn:aws:s3:::")
            and not n.get("uncertain")
        ):
            owners[n["native"][13:]].append(k)
    for account in {n["account"] for n in nodes.values() if n["origins"]}:
        lookup = {}
        for bucket, keys in owners.items():
            if len(keys) == 1 and nodes[keys[0]]["account"] != account:
                for region in ("", nodes[keys[0]]["region"]):
                    lookup[content_digest([account, bucket, region])] = keys[0]
        for key, node in nodes.items():
            if (
                node["account"] != account
                or node.get("uncertain")
                or node["service"] != "cloudfront"
            ):
                continue
            for ref in node["origins"]:
                if target := lookup.get(ref):
                    edge = {
                        "source": key,
                        "target": target,
                        "kind": "request",
                        "label": "Configured S3 origin",
                    }
                    edges[content_digest(edge)] = edge
    return nodes, list(edges.values())


def environment(app, name, title, reason, key):
    return {
        "app": app,
        "name": name,
        "title": title,
        "reason": reason,
        "key": key,
        "members": {},
        "review": {},
        "pinned": {},
    }


def discover(tenant, nodes, edges):
    """Use explicit membership first, then configured paths. Shared VPCs do not group apps."""
    groups = {}
    explicit = defaultdict(set)
    neighbours = defaultdict(set)
    incoming = set()
    for edge in edges:
        if edge["kind"] in ROUTES:
            left, right = edge["source"], edge["target"]
            neighbours[left].add(right)
            neighbours[right].add(left)
            incoming.add(right)
    for k, n in nodes.items():
        for tag in n["groups"]:
            explicit[(tag, n["environment"])].add(k)
    tagged = set()
    unique = set()
    for (tag, title), members in sorted(explicit.items()):
        same = (title, frozenset(members))
        if same in unique:
            continue
        unique.add(same)
        tagged.update(members)
        app = identity(tenant, "app", tag)
        key = identity(tenant, app, title)
        reason = (
            "Application tag"
            if tag.startswith("application")
            else "CloudFormation stack"
        )
        name = next(
            (
                nodes[k]["labels"][tag]
                for k in sorted(members)
                if tag in nodes[k]["labels"]
            ),
            None,
        )
        group = environment(
            app, name or f"{reason} · {tag.split('-')[-1][:8]}", title, reason, key
        )
        group["members"] = dict.fromkeys(members, "confirmed")
        groups[key] = group
    # Only walk through untagged nodes. Never merge explicitly identified apps.
    for group in groups.values():
        queue = list(group["members"])
        while queue:
            current = queue.pop()
            for other in neighbours[current]:
                if other in group["members"] or nodes[other]["environment"] not in (
                    "Unassigned",
                    group["title"],
                ):
                    continue
                if other in tagged:
                    if nodes[other]["data"]:
                        group["members"][other] = "suggested"
                    continue
                group["members"][other] = "suggested"
                queue.append(other)
    used = {k for g in groups.values() for k in g["members"]}
    for k in sorted(neighbours):
        if k in used:
            continue
        component = {k}
        todo = [k]
        while todo:
            for other in neighbours[todo.pop()]:
                if (
                    other not in used
                    and other not in component
                    and nodes[other]["environment"] == nodes[k]["environment"]
                ):
                    component.add(other)
                    todo.append(other)
        used.update(component)
        if len(component) < 2:
            continue
        root = min(component - incoming or component)
        app = identity(tenant, "trace", root)
        key = identity(tenant, app, "connected")
        group = environment(
            app,
            nodes[root]["name"],
            nodes[root]["environment"],
            "Configured connection",
            key,
        )
        group["members"] = dict.fromkeys(component, "suggested")
        groups[key] = group
    return groups


def evidence(nodes, edges):
    facts = defaultdict(set)
    for link in edges:
        for end in ("source", "target"):
            facts[link[end]].add("Connection " + content_digest(link))
    for key, n in nodes.items():
        facts[key].update("Group " + g for g in n["groups"])
        if n["environment"] != "Unassigned":
            facts[key].add("Environment " + n["environment"])
    return facts


def metadata(group):
    return {k: group[k] for k in ("app", "name", "title", "reason", "key")}


def replay(groups, nodes, facts, commands):
    aliases = {n["inventoryKey"]: k for k, n in nodes.items() if "inventoryKey" in n}
    for cmd in commands:
        g = groups.setdefault(cmd["key"], environment(**cmd["base"]))
        action = cmd["action"]
        if action == "rename":
            for other in groups.values():
                if other["app"] == g["app"]:
                    other["name"] = cmd["name"]
        elif action == "rename_environment":
            g["title"] = cmd["name"]
        elif action == "merge":
            target = groups.setdefault(
                cmd["target"]["key"], environment(**cmd["target"])
            )
            # Keep future additions and corrections on the merged application.
            target["members"].update(g["members"])
            target["pinned"].update(g["pinned"])
            groups.pop(cmd["key"])
        for change in cmd["changes"]:
            site = change["site"]
            target = groups.setdefault(site["key"], environment(**site))
            k = aliases.get(change["node"], change["node"])
            if k in nodes:
                target["pinned"][k] = change
    assigned = {
        (g["app"], k)
        for g in groups.values()
        for k, pin in g["pinned"].items()
        if pin["include"]
    }
    for group in groups.values():
        for k in list(group["members"]):
            if (group["app"], k) in assigned and k not in group["pinned"]:
                group["members"].pop(k)
        for k, change in group["pinned"].items():
            added = facts[k] - set(change["facts"])
            if change["include"]:
                group["members"][k] = "confirmed"
            else:
                group["members"].pop(k, None)
            if added:
                reasons = sorted({s.split(" ")[0] for s in added})
                group["review"][k] = ", ".join(reasons) + " changed"
                group["members"].setdefault(k, "suggested")


def resolve_groups(tenant, nodes, edges, commands, facts=None):
    groups = discover(tenant, nodes, edges)
    if commands:
        replay(
            groups,
            nodes,
            facts if facts is not None else evidence(nodes, edges),
            commands,
        )
    return groups


def revision(group, facts):
    return content_digest(
        [
            metadata(group),
            group["members"],
            group["pinned"],
            {k: sorted(facts[k]) for k in group["members"]},
        ]
    )


class Catalogue:
    def __init__(self, tenant, providers, at=None):
        self.tenant = tenant
        self.database_sources = {}
        self.visible = set(map(str, providers))
        self.nodes, self.edges = source_graph(tenant, at)
        commands = WorkloadChange.objects.filter(tenant_id=tenant)
        if at:
            commands = commands.filter(inserted_at__lte=at)
        self.facts = evidence(self.nodes, self.edges)
        base = resolve_groups(
            tenant,
            self.nodes,
            self.edges,
            commands.order_by("inserted_at", "pk").values_list("command", flat=True),
            self.facts,
        )
        self.allowed = {
            k for k, n in self.nodes.items() if n["provider"] in self.visible
        }
        self.groups = {}
        self.partial = set()
        self.memberships = defaultdict(set)
        restricted = set()
        for key, g in base.items():
            if g["members"].keys() - self.allowed:
                restricted.add(g["app"])
            visible = g["members"].keys() & self.allowed
            if visible:
                self.groups[key] = g
                for k in visible:
                    self.memberships[k].add(key)
        for key, g in self.groups.items():
            if g["app"] in restricted:
                self.partial.add(key)

    def edit(
        self,
        key,
        user,
        action,
        revision_id,
        selection,
        name="",
        target="",
        target_revision="",
    ):
        def checked(pk, expected):
            if pk not in self.groups:
                raise NotFound()
            if pk in self.partial:
                raise PermissionDenied()
            item = self.groups[pk]
            if revision(item, self.facts) != expected:
                raise ConflictException(
                    "Workload has changed. Refresh before applying your edit."
                )
            return item

        group = checked(key, revision_id)
        members = group["members"]
        nodes = set(selection) or (set(members) if action == "confirm" else set())
        cmd = {
            "action": action,
            "key": key,
            "base": metadata(group),
            "changes": [],
            "name": name,
        }
        if nodes - self.allowed:
            raise NotFound()
        if action != "add" and nodes - members.keys():
            raise ValidationError("Select resources in this environment.")
        if action == "dismiss" and any(members[k] != "suggested" for k in nodes):
            raise ValidationError("Only suggested resources can be dismissed.")
        if (
            action in {"rename", "rename_environment", "split", "new_environment"}
            and not name
        ):
            raise ValidationError("Enter a name.")
        if action not in {"rename", "rename_environment", "merge"} and not nodes:
            raise ValidationError("Select at least one resource.")
        if action in {"move", "merge", "share"}:
            if target == key:
                raise ValidationError("Choose another environment.")
            cmd["target"] = metadata(checked(target, target_revision))
        if action in {"split", "new_environment"}:
            app = str(uuid4()) if action == "split" else group["app"]
            cmd["target"] = {
                "app": app,
                "name": name if action == "split" else group["name"],
                "title": group["title"] if action == "split" else name,
                "reason": "Managed",
                "key": str(uuid4()),
            }
        for k in sorted(nodes):
            if action not in {"rename", "rename_environment", "merge", "share"}:
                cmd["changes"].append(
                    {
                        "site": metadata(group),
                        "node": k,
                        "facts": sorted(self.facts[k]),
                        "include": action in {"confirm", "add"},
                    }
                )
            if action in {"share", "move", "split", "new_environment"}:
                cmd["changes"].append(
                    {
                        "site": cmd["target"],
                        "node": k,
                        "facts": sorted(self.facts[k]),
                        "include": True,
                    }
                )
        WorkloadChange.objects.create(
            tenant_id=self.tenant, author_id=user, command=cmd
        )
        return cmd.get("target", metadata(group))
