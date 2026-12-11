"""Validate and identify allowlisted topology captured by an Ostya scan."""

import json
from datetime import datetime
from hashlib import sha256
from pathlib import Path

from jsonschema import Draft202012Validator
from jsonschema.exceptions import ValidationError

_SCHEMA = json.loads(Path(__file__).with_name("evidence-v1.schema.json").read_text())
Draft202012Validator.check_schema(_SCHEMA)
_VALIDATOR = Draft202012Validator(_SCHEMA)


class EvidenceContractError(ValueError):
    """The evidence does not match the shape or scope of the scan."""


def canonical_bytes(value) -> bytes:
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    ).encode()


def content_digest(value) -> str:
    return sha256(canonical_bytes(value)).hexdigest()


def resource_id(cloud, account, region, service, kind, native_id) -> str:
    return "r-" + content_digest([cloud, account, region, service, kind, native_id])


def relationship_id(source, target, kind, qualifier) -> str:
    return "e-" + content_digest([source, target, kind, qualifier])


def _index(items, name):
    by_id = {item["id"]: item for item in items}
    if len(by_id) != len(items):
        raise EvidenceContractError(f"Duplicate {name} identity")
    return by_id


def _validate_native_scope(cloud, account, resource):
    native = resource["nativeId"]
    if cloud == "aws" and native.startswith("arn:"):
        parts = native.split(":", 5)
        if len(parts) != 6:
            raise EvidenceContractError("Invalid native ARN")
        _, _, _, region, owner, _ = parts
        if (owner.isdecimal() and owner != account) or (
            region and region != resource["region"]
        ):
            raise EvidenceContractError("Native ARN belongs to another scope")
    if cloud == "azure":
        parts = native.lower().split("/")
        if len(parts) >= 3 and parts[1] == "subscriptions" and parts[2] != account:
            raise EvidenceContractError(
                "Native resource belongs to another subscription"
            )


def validate_snapshot(snapshot) -> None:
    try:
        _VALIDATOR.validate(snapshot)
    except ValidationError as error:
        path = ".".join(map(str, error.absolute_path)) or "snapshot"
        raise EvidenceContractError(
            f"Invalid architecture evidence at {path}"
        ) from None

    try:
        start = datetime.fromisoformat(snapshot["window"]["startedAt"])
        end = datetime.fromisoformat(snapshot["window"]["endedAt"])
    except ValueError:
        raise EvidenceContractError("Invalid evidence collection timestamp") from None
    if end < start:
        raise EvidenceContractError("Collection ended before it started")

    source = snapshot["source"]
    account = source["accountId"]
    cloud = source["cloud"]
    if (cloud == "aws") != account.isdecimal():
        raise EvidenceContractError("Account identifier does not match cloud")
    scope = set(source["regions"]), set(source["services"])
    reads = _index(snapshot["coverage"], "collection")
    facts = _index(snapshot["evidence"], "evidence")
    resources = _index(snapshot["resources"], "resource")
    relationships = _index(snapshot["relationships"], "relationship")
    for collection in (reads, resources):
        for item in collection.values():
            if item["region"] not in scope[0] or item["service"] not in scope[1]:
                raise EvidenceContractError("Evidence is outside the scan scope")
    for fact in facts.values():
        read = reads.get(fact["readId"])
        if not read or read["status"] != "collected":
            raise EvidenceContractError("Evidence requires a successful nonempty read")

    for collection in (resources, relationships):
        if any(
            ref not in facts for item in collection.values() for ref in item["evidence"]
        ):
            raise EvidenceContractError("Missing evidence reference")

    for resource in resources.values():
        if resource["accountId"] != account:
            raise EvidenceContractError("Resource is outside the account scope")
        _validate_native_scope(cloud, account, resource)
        placement = resource.get("placement", {})
        for kind in ("vpc", "vnet", "subnet"):
            if kind in placement:
                parent = resources.get(placement[kind])
                if (
                    not parent
                    or parent["kind"] != kind
                    or parent["region"] != resource["region"]
                ):
                    raise EvidenceContractError("Unresolved resource placement")
        if "resourceGroup" in placement:
            group = resources.get(placement["resourceGroup"])
            if (
                cloud != "azure"
                or not group
                or group["kind"] != "resource-group"
                or group["region"] != "global"
                or resource["id"] == group["id"]
                or not resource["nativeId"].startswith(
                    f"{group['nativeId']}/providers/"
                )
            ):
                raise EvidenceContractError("Unresolved Azure resource group")
        for subnet in placement.get("subnets", []):
            parent = resources.get(subnet)
            if (
                not parent
                or parent["kind"] != "subnet"
                or parent["region"] != resource["region"]
            ):
                raise EvidenceContractError("Unresolved resource subnet attachment")

    for edge in relationships.values():
        if edge["source"] not in resources or edge["target"] not in resources:
            raise EvidenceContractError("Unresolved relationship endpoint")
        if edge["kind"] == "placement" and edge["source"] == edge["target"]:
            raise EvidenceContractError("A placement relation cannot contain itself")
    for gap in snapshot["gaps"]:
        if gap["readId"] not in reads or (
            "source" in gap and gap["source"] not in resources
        ):
            raise EvidenceContractError("Unresolved evidence gap")
    if any(
        row["resourceId"] not in resources for row in snapshot.get("assessments", [])
    ):
        raise EvidenceContractError("Finding is outside the evidence resource scope")
