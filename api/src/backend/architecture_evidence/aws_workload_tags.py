"""Group known workload resources using explicit, redacted AWS tag identities."""

from copy import deepcopy
from datetime import UTC, datetime
from time import monotonic

from architecture_evidence.aws_collector import COLLECTION_PAGE_SIZE, AwsEvidenceRegion
from architecture_evidence.contract import content_digest, validate_snapshot

_SUPPORTED = {
    "lambda",
    "sqs",
    "events",
    "stepfunctions",
    "elasticloadbalancing",
    "dynamodb",
}
_APPLICATION_KEYS = {"application", "app", "app.kubernetes.io/name"}
_STACK_KEY = "aws:cloudformation:stack-id"


def _keys(region, tags):
    for tag in tags:
        key, value = tag.get("Key", ""), tag.get("Value", "")
        if not isinstance(value, str) or not 0 < len(value.strip()) <= 256:
            continue
        if key in _APPLICATION_KEYS:
            yield "application-" + content_digest([region.account, key, value.strip()])
        elif (
            key == _STACK_KEY
            and region.scoped_arn(value)
            and ":cloudformation:" in value
            and ":stack/" in value
        ):
            yield "stack-" + content_digest([region.account, value])


def capture_workload_tags(session, snapshot):
    output = deepcopy(snapshot)
    output["source"]["services"] = sorted(
        set(output["source"]["services"]) | {"resourcegroupstaggingapi"}
    )
    budget = {"remaining": 18, "deadline": monotonic() + 20}
    for name in output["source"]["regions"]:
        if name == "global":
            continue
        region = AwsEvidenceRegion(session, output, name, budget)
        candidates = sorted(
            native
            for native in region.resources
            if region.scoped_arn(native) and native.split(":", 3)[2] in _SUPPORTED
        )
        for offset in range(0, len(candidates), COLLECTION_PAGE_SIZE):
            group = candidates[offset : offset + COLLECTION_PAGE_SIZE]
            read, rows = region.read(
                "resourcegroupstaggingapi",
                "get_resources",
                "ResourceTagMappingList",
                scope=group,
                paginated=False,
                ResourceARNList=group,
            )
            known = set(group)
            for row in rows:
                native = row.get("ResourceARN")
                if native not in known:
                    continue
                workload_groups = sorted(set(_keys(region, row.get("Tags", []))))[:4]
                if workload_groups:
                    node = region.by_id[region.resources[native]]
                    node["workloadGroups"] = workload_groups
                    node["evidence"].append(region._fact(read, workload_groups))
    output["window"]["endedAt"] = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    validate_snapshot(output)
    return output
