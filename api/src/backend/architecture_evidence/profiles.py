"""Freeze selected standards and check structured rules against the saved design."""

from uuid import UUID

from api.models import ArchitectureProfile
from architecture_evidence.contract import EvidenceContractError, content_digest

_COMPUTE = {
    ("lambda", "function"): "serverless",
    ("microsoft.web", "function-app"): "serverless",
    ("ec2", "instance"): "vm",
    ("microsoft.compute", "virtual-machine"): "vm",
    ("eks", "cluster"): "eks",
    ("ecs", "service"): "ecs",
    ("microsoft.containerservice", "managed-cluster"): "aks",
}


class ProfileConflict(EvidenceContractError):
    """The proposal needs a decision about the selected standards."""


def resolve_profile(tenant_id, cloud, choice):
    if choice == "none":
        return {"mode": "opt-out"}
    available = ArchitectureProfile.objects.filter(tenant_id=tenant_id, cloud=cloud)
    if choice == "default":
        profile = available.filter(is_default=True).first()
        if profile is None:
            return {"mode": "default"}
    else:
        try:
            profile = available.filter(pk=UUID(choice)).first()
        except ValueError:
            profile = None
        if profile is None:
            raise EvidenceContractError("Choose a profile for this design's cloud.")
    settings = {
        "id": str(profile.pk),
        "name": profile.name,
        "cloud": profile.cloud,
        "version": profile.version,
        "region": profile.region,
        "compute": profile.compute,
        "principles": profile.principles,
    }
    return {
        "mode": "default" if choice == "default" else "selected",
        "settings": settings,
        "digest": content_digest(settings),
    }


def review_profile(graph, profile):
    settings = profile.get("settings")
    findings = []
    if settings:
        region = settings["region"]
        compute = settings["compute"]
        for node in graph["resources"]:
            resource = node["source"]
            proposed = node["state"] == "proposed"
            actual = resource["region"]
            if region and actual not in ("global", region):
                if proposed:
                    raise ProfileConflict(
                        "Choose a proposed region compatible with the pinned profile."
                    )
                findings.append(
                    {
                        "status": "requires-decision",
                        "resourceId": node["id"],
                        "rule": "region",
                        "detail": f"The deployed resource is in {actual}. The profile specifies {region}.",
                    }
                )
            actual_compute = _COMPUTE.get((resource["service"], resource["kind"]))
            containers = {"eks", "ecs", "aks"}
            compute_conflict = actual_compute and (
                (compute == "serverless" and actual_compute != "serverless")
                or (
                    compute in containers
                    and actual_compute in containers
                    and actual_compute != compute
                )
            )
            if compute_conflict:
                if proposed:
                    raise ProfileConflict(
                        "Choose proposed compute compatible with the pinned profile."
                    )
                findings.append(
                    {
                        "status": "requires-decision",
                        "resourceId": node["id"],
                        "rule": "compute",
                        "detail": f"The deployed resource uses {actual_compute}. The profile specifies {compute}.",
                    }
                )
        findings.extend(
            {
                "status": "review-required",
                "rule": "principle",
                "principle": text,
                "detail": "Record supporting design evidence before assessing this principle.",
            }
            for text in settings["principles"]
        )
        if graph["questions"]:
            findings.append(
                {
                    "status": "review-required",
                    "rule": "evidence",
                    "detail": "Resolve open questions before reviewing the affected configuration.",
                }
            )
    return {
        "graphDigest": content_digest(graph),
        "profileDigest": profile.get("digest"),
        "findings": findings,
    }
