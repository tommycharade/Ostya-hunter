"""Build an editable baseline while retaining the scan facts and their provenance."""

import json
import re
from copy import deepcopy
from pathlib import Path

from architecture_evidence.contract import EvidenceContractError, content_digest

SERVICES = json.loads(Path(__file__).with_name("design-services.json").read_text())
_REGION = re.compile(r"[a-z0-9-]{1,40}")
_PROPOSAL = re.compile(r"p[1-8]")
_SERVICE_NAME = re.compile(r"[A-Za-z0-9 _-]{1,60}")
_DESIGN_FIELDS = {"purpose", "capacity", "runtime", "network", "security", "notes"}


def initial_design_graph(snapshot_id, snapshot, selection):
    nodes = {item["id"]: item for item in snapshot["resources"]}
    edges = {item["id"]: item for item in snapshot["relationships"]}
    selected = set(selection["resourceIds"])
    route_ids = selection["relationshipIds"]
    if (
        not selected
        or not selected <= nodes.keys()
        or not set(route_ids) <= edges.keys()
    ):
        raise EvidenceContractError("Design selection is outside the saved scan.")
    routes = [edges[identity] for identity in route_ids]
    if any(
        edge["source"] not in selected or edge["target"] not in selected
        for edge in routes
    ):
        raise EvidenceContractError("Design route endpoints are outside the selection.")

    dependencies = set(selected)
    queue = sorted(selected)
    for identity in queue:
        placement = nodes[identity].get("placement", {})
        references = [
            placement.get("vpc"),
            placement.get("vnet"),
            placement.get("subnet"),
            placement.get("resourceGroup"),
            *placement.get("subnets", []),
        ]
        for reference in references:
            if reference and reference in nodes and reference not in dependencies:
                dependencies.add(reference)
                queue.append(reference)
    scope = snapshot["source"]
    return {
        "schemaVersion": 1,
        "cloud": scope["cloud"],
        "accountId": scope["accountId"],
        "baseline": {
            "scanId": scope["scanId"],
            "snapshotId": str(snapshot_id),
            "snapshotDigest": content_digest(snapshot),
        },
        "resources": [
            {
                "id": identity,
                "state": "observed",
                "role": "workload" if identity in selected else "supporting",
                "source": deepcopy(nodes[identity]),
                "details": {},
            }
            for identity in queue
        ],
        "relationships": [
            {"id": edge["id"], "state": "observed", "source": deepcopy(edge)}
            for edge in routes
        ],
        "questions": [
            deepcopy(gap)
            for gap in snapshot["gaps"]
            if not gap.get("source") or gap["source"] in dependencies
        ],
        "decisions": [],
        "confirmations": [],
    }


def revise_design_metadata(graph, changes, actor, recorded_at):
    """Apply explicit edits without mutating collected graph objects."""
    updated = deepcopy(graph)
    originals = {resource["id"]: resource for resource in updated["resources"]}
    for change in changes:
        identity = change["resourceId"]
        if identity not in originals:
            raise EvidenceContractError("Design change refers to an unknown resource.")
        resource = originals[identity]
        operation = change["operation"]
        if operation == "detail":
            resource["details"][change["field"]] = {
                "value": change["value"],
                "state": "proposed",
                "authorId": str(actor),
            }
        elif operation == "confirm":
            if resource["state"] != "observed":
                raise EvidenceContractError(
                    "Confirmations require a resource from the saved scan."
                )
            updated["confirmations"].append(
                {
                    "resourceId": identity,
                    "behavior": change["value"],
                    "authorId": str(actor),
                    "recordedAt": recorded_at,
                    "evidence": resource["source"]["evidence"],
                }
            )
        else:
            raise EvidenceContractError("Unrecognised design change.")
    return updated


def _valid_text(value, maximum):
    return isinstance(value, str) and 0 < len(value.strip()) <= maximum


def apply_design_proposal(graph, plan, base_revision):
    if (
        not isinstance(plan, dict)
        or set(plan) != {"message", "clarification", "edits"}
        or not _valid_text(plan["message"], 1600)
        or type(plan["clarification"]) is not bool
        or not isinstance(plan["edits"], list)
        or len(plan["edits"]) > 16
        or any(not isinstance(edit, dict) for edit in plan["edits"])
        or (plan["clarification"] and plan["edits"])
    ):
        raise EvidenceContractError(
            "The design response does not match the approved shape."
        )

    candidate = deepcopy(graph)
    resources = candidate["resources"]
    aliases = {f"n{index + 1}": item for index, item in enumerate(resources)}
    services = SERVICES[candidate["cloud"]]
    for edit in plan["edits"]:
        if edit.get("operation") != "add-resource":
            continue
        alias, service, region, name = (
            edit.get(field) for field in ("id", "service", "region", "name")
        )
        if (
            len(resources) >= 48
            or not isinstance(alias, str)
            or not _PROPOSAL.fullmatch(alias)
            or alias in aliases
            or not isinstance(service, str)
            or service not in services
            or not isinstance(region, str)
            or not _REGION.fullmatch(region)
            or not _valid_text(name, 60)
            or not _SERVICE_NAME.fullmatch(name)
            or not _valid_text(edit.get("purpose"), 1200)
        ):
            raise EvidenceContractError(
                "A proposed resource is outside the design contract."
            )
        identity = "p-" + content_digest([str(base_revision), alias])
        code, kind = services[service]
        node = {
            "id": identity,
            "state": "proposed",
            "role": "workload",
            "source": {
                "id": identity,
                "accountId": candidate["accountId"],
                "region": region,
                "service": code,
                "kind": kind,
                "nativeId": name.strip().replace(" ", "-"),
                "evidence": [],
            },
            "details": {
                "purpose": {
                    "value": edit["purpose"],
                    "state": "proposed",
                    "authorId": "architect",
                }
            },
        }
        resources.append(node)
        aliases[alias] = node
        candidate["decisions"].append(
            {"state": "proposed", "resourceId": identity, "detail": edit["purpose"]}
        )

    relationship_ids = {edge["id"] for edge in candidate["relationships"]}
    for edit in plan["edits"]:
        operation = edit.get("operation")
        if operation == "add-resource":
            continue
        if operation == "detail":
            resource = aliases.get(edit.get("resourceId", ""))
            field, value = edit.get("field"), edit.get("value")
            if (
                resource is None
                or field not in _DESIGN_FIELDS
                or not _valid_text(value, 1200)
            ):
                raise EvidenceContractError(
                    "A proposed edit is outside the saved design."
                )
            resource["details"][field] = {
                "value": value,
                "state": "proposed",
                "authorId": "architect",
            }
            continue
        if operation != "add-relationship":
            raise EvidenceContractError(
                "The design response proposed an unsupported edit."
            )
        source, target = (
            aliases.get(edit.get("source", "")),
            aliases.get(edit.get("target", "")),
        )
        kind, purpose = edit.get("kind"), edit.get("purpose")
        if (
            source is None
            or target is None
            or source["id"] == target["id"]
            or kind not in {"request", "event", "failure", "placement", "configuration"}
            or not _valid_text(purpose, 1200)
        ):
            raise EvidenceContractError(
                "A proposed relationship has an invalid endpoint."
            )
        if kind == "placement" and (
            source["source"]["region"] != target["source"]["region"]
            or target["source"]["kind"] not in {"vpc", "vnet", "subnet"}
        ):
            raise EvidenceContractError(
                "Proposed network attachment is outside its placement scope."
            )
        identity = "p-" + content_digest(
            [str(base_revision), source["id"], target["id"], kind, purpose]
        )
        if identity in relationship_ids:
            raise EvidenceContractError("The design response repeated a relationship.")
        relationship_ids.add(identity)
        candidate["relationships"].append(
            {
                "id": identity,
                "state": "proposed",
                "source": {
                    "id": identity,
                    "source": source["id"],
                    "target": target["id"],
                    "kind": kind,
                    "qualifier": purpose[:120],
                    "evidence": [],
                },
            }
        )
        candidate["decisions"].append(
            {"state": "proposed", "relationshipId": identity, "detail": purpose}
        )
    return candidate
