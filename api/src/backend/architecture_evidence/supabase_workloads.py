"""Overlay declared dependencies on authorised resources, never infer joins by name."""

from collections import defaultdict

from api.models import DiscoverySource
from architecture_evidence.workload_index import identity
from architecture_evidence.workloads import environment, revision


def include_sources(cat, providers, at):
    sources = (
        DiscoverySource.objects.filter(
            tenant_id=cat.tenant,
            resource__tenant_id=cat.tenant,
            resource__provider__in=providers,
            resource__provider__tenant_id=cat.tenant,
            resource__provider__connected=True,
            resource__provider__is_deleted=False,
            scope__kind="supabase",
        )
        .select_related("resource__provider")
        .order_by("inserted_at", "pk")
    )
    if at:
        sources = sources.filter(inserted_at__lte=at)
    anchors = defaultdict(list)
    for key in cat.allowed:
        anchors[cat.nodes[key]["resource"]].append(key)

    for source in sources:
        asset = source.resource
        scope = source.scope
        resource = str(asset.pk)
        cat.database_sources[str(source.pk)] = (source.inserted_at, resource)
        stamp = source.inserted_at.isoformat()
        common = {
            "provider": str(asset.provider_id),
            "region": "",
            "at": stamp,
            "scan": None,
            "resource": None,
            "service": "supabase",
            "data": False,
            "account": scope["account"],
        }
        if asset.provider.provider == "vercel" and resource not in anchors:
            app = identity(cat.tenant, "vercel-project", resource)
            group = identity(cat.tenant, app, "environment")
            root = identity(cat.tenant, app, "resource")
            g = environment(
                app, asset.name, "Vercel", "Approved database connections", group
            )
            g["bound"] = True
            cat.groups[group] = g
            cat.nodes[root] = {
                **common,
                "key": root,
                "service": "vercel",
                "kind": "project",
                "account": asset.provider.alias or "Project",
                "name": asset.name,
                "resource": resource,
            }
            cat.allowed.add(root)
            cat.memberships[root].add(group)
            g["members"][root] = "confirmed"
            anchors[resource].append(root)
        for root in anchors[resource]:
            database = identity(cat.tenant, root, "postgres", scope["project"])
            table = identity(cat.tenant, root, "table", str(source.id))
            if database not in cat.nodes:
                cat.nodes[database] = dict(
                    common, key=database, kind="database", name="Postgres"
                )
                cat.edges.append(
                    {
                        "source": root,
                        "target": database,
                        "kind": "configuration",
                        "label": "Connected to",
                    }
                )
            cat.nodes[table] = dict(
                common,
                key=table,
                kind="table",
                name=scope["name"],
                data=True,
                discoverySource=str(source.pk),
                discoveryAsset=resource,
            )
            cat.edges.append(
                {
                    "source": database,
                    "target": table,
                    "kind": "configuration",
                    "label": "Table",
                }
            )
            for group in cat.memberships[root]:
                g = cat.groups[group]
                if "base_revision" not in g:
                    g["base_revision"] = revision(g, cat.facts)
                for key in (database, table):
                    cat.memberships[key].add(group)
                    cat.allowed.add(key)
                    g["members"][key] = g["members"][root]
