"""Attach compact findings summaries to resources that match the exact scan."""

from collections import defaultdict

from api.models import ResourceFindingMapping
from django.db.models import F, TextField, Value
from django.db.models.functions import Lower, Replace

_LIMIT = 4000


def attach_assessments(snapshot, scan):
    matches = defaultdict(list)
    for node in snapshot["resources"]:
        matches[(node["nativeId"], node["region"])].append(node["id"])
    exact = {identity: ids[0] for identity, ids in matches.items() if len(ids) == 1}
    if not exact:
        return snapshot

    scoped = ResourceFindingMapping.objects.filter(
        tenant_id=scan.tenant_id,
        finding__tenant_id=scan.tenant_id,
        finding__scan_id=scan.pk,
        resource__tenant_id=scan.tenant_id,
        resource__provider_id=scan.provider_id,
    )
    azure = snapshot["source"]["cloud"] == "azure"
    identity = Lower("resource__uid") if azure else F("resource__uid")
    region = (
        Replace(Lower("resource__region"), Value(" "), output_field=TextField())
        if azure
        else F("resource__region")
    )
    mapped = (
        scoped.annotate(architecture_uid=identity, architecture_region=region)
        .filter(
            architecture_uid__in={key[0] for key in exact},
            architecture_region__in={key[1] for key in exact},
        )
        .order_by("resource_id", "finding_id")
        .values_list(
            "architecture_uid",
            "architecture_region",
            "finding_id",
            "finding__check_id",
            "finding__check_metadata",
            "finding__status",
            "finding__severity",
        )
    )[: _LIMIT + 1]
    rows = list(mapped)
    assessments = []
    for native_id, region, finding, check, metadata, status, severity in rows[:_LIMIT]:
        resource = exact.get((native_id, region))
        if resource is None:
            continue
        title = (
            (metadata.get("checktitle") or metadata.get("CheckTitle"))
            if isinstance(metadata, dict)
            else None
        )
        assessments.append(
            {
                "findingId": str(finding),
                "resourceId": resource,
                "title": (title if isinstance(title, str) and title.strip() else check)[
                    :240
                ],
                "status": status,
                "severity": severity,
            }
        )
    return {
        **snapshot,
        "assessments": assessments,
        "assessmentCoverage": "partial" if len(rows) > _LIMIT else "mapped",
    }
