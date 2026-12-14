"""Select a complete baseline per provider and overlay newer scoped observations."""

from api.models import Finding, Provider, StatusChoices
from django.db.models import Q, Subquery


def provider_ids(tenant, allowed, fields):
    qs = Provider.objects.filter(tenant_id=tenant, id__in=allowed)
    if "provider_id" in fields:
        qs = qs.filter(pk__in=fields["provider_id"])
    if "provider_type" in fields:
        qs = qs.filter(provider__in=fields["provider_type"])
    return set(map(str, qs.values_list("id", flat=True)))


def choose(tenant, scans, allowed, fields):
    """Only observed identities can supersede earlier findings in a narrow scan."""
    required = provider_ids(tenant, allowed, fields)
    included = []
    seen = set()
    complete = set()
    sources = []
    for scan in (
        scans.filter(provider_id__in=required)
        .only(
            "id", "provider_id", "trigger", "scanner_args", "completed_at", "started_at"
        )
        .order_by("provider_id", "-completed_at", "-id")
        .iterator()
    ):
        provider = str(scan.provider_id)
        if provider in complete:
            continue
        full = scan.is_full_scope()
        seen.add(provider)
        if full:
            complete.add(provider)
        included.append(scan.pk)
        scope = scan.scanner_args or {}
        sources.append(
            {
                "id": str(scan.pk),
                "provider_id": provider,
                "full": full,
                "completed_at": scan.completed_at.isoformat(),
                "started_at": scan.started_at.isoformat() if scan.started_at else None,
                "scope": {
                    k: scope[k]
                    for k in (
                        "regions",
                        "checks",
                        "services",
                        "resource_arns",
                        "resource_uids",
                        "categories",
                    )
                    if scope.get(k)
                },
            }
        )
    candidates = scans.filter(id__in=included).order_by().values("id")
    observations = Finding.objects.filter(
        tenant_id=tenant, scan__tenant_id=tenant, scan_id__in=Subquery(candidates)
    )
    unassessed = (
        Q(status=StatusChoices.MANUAL)
        | Q(status_extended__icontains="AccessDenied")
        | Q(status_extended__icontains="access denied")
    )
    latest = (
        observations.exclude(unassessed)
        .order_by(
            "scan__provider_id",
            "check_id",
            "uid",
            "-scan__completed_at",
            "-scan_id",
            "-id",
        )
        .distinct("scan__provider_id", "check_id", "uid")
        .values("id")
    )
    current = observations.filter(pk__in=Subquery(latest))
    missing = []
    if not seen:
        missing.append("No completed scan in scope")
    elif required - seen:
        missing.append("Missing completed scans for selected providers")
    if seen - complete:
        missing.append("Only targeted scans available for some providers")
    if seen:
        evaluated = current.filter(status__in=[StatusChoices.FAIL, StatusChoices.PASS])
        proved = set(
            map(
                str,
                evaluated.order_by()
                .values_list("scan__provider_id", flat=True)
                .distinct(),
            )
        )
        if seen - proved:
            missing.append("No assessed findings for one or more providers")
        if observations.filter(unassessed).exists():
            missing.append("Manual or denied checks require review")
        # The requested values must be observed on each contributing provider.
        # First apply all dimensions, then measure each dimension within that intersection.
        dims = {
            "check_id": "check_id__in",
            "resource_regions": "resource_regions__overlap",
            "resource_services": "resource_services__overlap",
            "resource_uid": "resources__uid__in",
            "resource_types": "resource_types__overlap",
            "resource_groups": "resource_groups__in",
            "categories": "categories__overlap",
        }
        requested = {key: fields[key] for key in dims if key in fields}
        if requested:
            scoped = evaluated.filter(**{dims[key]: v for key, v in requested.items()})
            if "resource_uid" in requested:
                scoped = scoped.filter(resources__tenant_id=tenant)
            for key, values in requested.items():
                path = dims[key].rsplit("__", 1)[0]
                observed = {provider: set() for provider in seen}
                for provider, record in (
                    scoped.order_by()
                    .values_list("scan__provider_id", path)
                    .distinct()
                    .iterator()
                ):
                    observed[str(provider)].update(
                        record if isinstance(record, list) else [record]
                    )
                if any(set(values) - items for items in observed.values()):
                    missing.append("Unobserved " + key.replace("_", " "))
    coverage = {
        "state": "not_evaluated" if not seen else "partial" if missing else "evaluated",
        "missing": missing,
        "providers": len(required),
        "observed": len(seen),
        "last_completed_at": max((x["completed_at"] for x in sources), default=None),
        "sources": sources,
    }
    return candidates, latest, coverage
