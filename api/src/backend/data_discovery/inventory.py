"""Use only Hunter inventory. Never instantiate an AWS client on this path."""

import os
import re
from datetime import timedelta

from api.models import DiscoverySource, Resource, ResourceScanSummary, Scan
from django.db.models import F, Q, TextField, Value
from django.db.models.functions import Replace
from django.utils import timezone
from rest_framework.exceptions import NotFound, ValidationError


def processing_account():
    account = os.getenv("DISCOVERY_PROCESSING_ACCOUNT", "")
    return account if re.fullmatch("[0-9]{12}", account) else None


def resources(tenant, providers):
    return (
        Resource.objects.filter(
            tenant_id=tenant,
            provider__in=providers,
            provider__tenant_id=tenant,
            provider__provider="aws",
            provider__connected=True,
            provider__is_deleted=False,
            service__in=("s3", "cloudwatch", "logs"),
        )
        .filter(
            Q(uid__startswith="arn:aws:s3:::")
            | Q(uid__startswith="arn:aws:logs:", uid__contains=":log-group:")
        )
        .select_related("provider")
        .defer("details", "metadata", "text_search")
    )


def identity(obj):
    account = obj.provider.uid
    if obj.partition not in (None, "", "aws") or not re.fullmatch("[0-9]{12}", account):
        return None
    if obj.service == "s3" and obj.type.lower() in (
        "awss3bucket",
        "bucket",
        "s3-bucket",
    ):
        match = re.fullmatch(
            r"arn:aws:s3:::([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])", obj.uid
        )
        if match and ".." not in obj.uid and not re.fullmatch(r"[0-9.]+", match[1]):
            return "s3", match[1]
    if obj.service in ("cloudwatch", "logs") and obj.type.lower() in (
        "awslogsloggroup",
        "log-group",
        "loggroup",
    ):
        match = re.fullmatch(
            r"arn:aws:logs:([a-z0-9-]+):([0-9]{12}):log-group:([a-zA-Z0-9_./#-]{1,512})(?::\*)?",
            obj.uid,
        )
        if match and (match[1], match[2]) == (obj.region, account):
            return "logs", match[3]
    return None


def describe(tenant, rows):
    scans = {
        s.provider_id: s
        for s in Scan.objects.filter(
            tenant_id=tenant,
            provider_id__in={r.provider_id for r in rows},
        )
        .latest_per_provider()
        .only("id", "provider_id", "completed_at", "trigger")
    }
    present = set(
        ResourceScanSummary.objects.filter(
            tenant_id=tenant,
            scan_id__in=[s.id for s in scans.values()],
            resource_id__in=[r.id for r in rows],
        ).values_list("scan_id", "resource_id", "region", "service", "resource_type")
    )
    registered = set(
        DiscoverySource.objects.filter(
            tenant_id=tenant, resource_id__in=[r.id for r in rows]
        ).values_list("resource_id", flat=True)
    )
    now = timezone.now()
    for obj in rows:
        match = identity(obj)
        kind, name = match or (
            "s3" if obj.service == "s3" else "logs",
            "Unrecognised inventory entry",
        )
        scan = scans.get(obj.provider_id)
        observed = scan.completed_at if scan else None
        reason = ""
        if not match:
            reason = "Inventory identity mismatch"
        elif obj.region != "eu-west-2":
            reason = "Processing region unavailable"
        elif (
            not observed
            or scan.trigger not in Scan.LIVE_SCAN_TRIGGERS
            or not now - timedelta(hours=24) <= observed <= now
            or (scan.pk, obj.pk, obj.region, obj.service, obj.type) not in present
        ):
            reason = "Missing from recent inventory"
        elif not processing_account():
            reason = "Processing account unavailable"
        yield {
            "id": str(obj.pk),
            "type": "discovery-candidates",
            "attributes": {
                "name": name,
                "kind": kind,
                "account": obj.provider.uid,
                "region": obj.region,
                "registered": obj.pk in registered,
                "reason": reason,
                "observed": observed,
            },
        }


def candidates(tenant, providers, params):
    try:
        page = int(params.get("page[number]", 1))
        size = int(params.get("page[size]", 10))
    except ValueError:
        raise ValidationError("Invalid inventory page.") from None
    search = params.get("filter[search]", "").strip()
    if not 1 <= page <= 10000 or not 1 <= size <= 50 or len(search) > 100:
        raise ValidationError("Invalid inventory query.")
    query = resources(tenant, providers)
    if search:
        query = query.filter(
            Q(uid__icontains=search)
            | Q(provider__uid__icontains=search)
            | Q(region__icontains=search)
        )
    query = (
        query.annotate(
            canonical=Replace(
                F("uid"), Value(":*"), Value(""), output_field=TextField()
            )
        )
        .order_by("provider_id", "canonical", "uid", "id")
        .distinct("provider_id", "canonical")
    )
    start = (page - 1) * size
    rows = list(query[start : start + size + 1])
    return {
        "data": list(describe(tenant, rows[:size])),
        "meta": {"next": len(rows) > size},
    }


def select(tenant, providers, pk):
    try:
        obj = (
            resources(tenant, providers)
            .select_for_update(of=("self", "provider"))
            .get(pk=pk)
        )
    except Resource.DoesNotExist:
        raise NotFound() from None
    info = next(describe(tenant, [obj]))["attributes"]
    if info["reason"]:
        raise ValidationError(info["reason"])
    return obj, info
