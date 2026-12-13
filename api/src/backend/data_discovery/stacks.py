"""Create a dedicated signed stack, retire its exact ID and check role absence."""

import json

from architecture_evidence.agent_access import record
from botocore.exceptions import ClientError
from data_discovery import managed, registry
from data_discovery.automation import (
    QUIET,
    absence_start,
    check_signature,
    digest,
    event,
    log,
    validate_id,
)
from data_discovery.managed import require
from data_discovery.onboarding import encode
from django.utils import timezone


def describe(cf, target, stack_id):
    result = cf.describe_stacks(StackName=stack_id or target["stack"])
    require(not result.get("NextToken") and len(result["Stacks"]) == 1)
    stack = result["Stacks"][0]
    validate_id(target, stack["StackId"])
    require(
        stack["StackName"] == target["stack"]
        and (not stack_id or stack["StackId"] == stack_id)
    )
    return stack


def token(intent):
    return "discovery-" + intent.pk.hex


def recover(cf, source, target, approval):
    """Never adopt a namesake after a lost create reply. Prove the root event."""
    intent = event(source, "STACK_CREATE_REQUESTED")
    stack = describe(cf, target, None)
    uid = stack["StackId"]
    args = {"StackName": uid}
    for _ in range(4):
        page = cf.describe_stack_events(**args)
        if any(
            row.get("ClientRequestToken") == token(intent)
            and row.get("StackId") == uid
            and row.get("ResourceType") == "AWS::CloudFormation::Stack"
            and row.get("LogicalResourceId") == target["stack"]
            and row.get("ResourceStatus") == "CREATE_IN_PROGRESS"
            for row in page["StackEvents"]
        ):
            log(source, "STACK_IDENTIFIED", approval, stack_id=uid)
            return uid
        if not page.get("NextToken"):
            break
        args["NextToken"] = page["NextToken"]
    raise ValueError("Unverified stack")


def provision(source, target, approval, release, template, create):
    previous = registry.latest(source.tenant_id, source.grant)
    if previous:
        return {"state": "VERIFIED", "runtime": str(previous.pk)}
    cf = managed.client("cloudformation", target["region"])
    if event(source, "STACK_REJECTED"):
        return {"state": "FAILED"}
    identified = event(source, "STACK_IDENTIFIED")
    if identified:
        uid = validate_id(target, identified.detail["stack_id"])
    elif create:
        intent = event(source, "STACK_CREATE_REQUESTED")
        check_signature(target, approval)
        try:
            result = cf.create_stack(
                StackName=target["stack"],
                TemplateBody=encode(template).decode(),
                Parameters=[
                    {"ParameterKey": key, "ParameterValue": value}
                    for key, value in sorted(release["plan"]["parameters"].items())
                ],
                Capabilities=["CAPABILITY_NAMED_IAM"],
                ClientRequestToken=token(intent),
                OnFailure="ROLLBACK",
            )
        except ClientError as exc:
            # Only a first-attempt, explicit service refusal rules out a lost
            # success. Ambiguous responses must recover by the root event.
            metadata = exc.response.get("ResponseMetadata", {})
            if not (
                exc.response["Error"]["Code"]
                in ("AccessDenied", "AccessDeniedException")
                and metadata.get("HTTPStatusCode") == 403
                and metadata.get("RetryAttempts") == 0
            ):
                raise
            log(source, "STACK_REJECTED", approval)
            return {"state": "FAILED"}
        uid = validate_id(target, result["StackId"])
        log(source, "STACK_IDENTIFIED", approval, stack_id=uid)
        return {"state": "CREATING"}
    else:
        uid = recover(cf, source, target, approval)
        return {"state": "IDENTIFIED"}
    state = describe(cf, target, uid)["StackStatus"]
    if state == "CREATE_IN_PROGRESS":
        return {"state": "CREATING"}
    if state in (
        "CREATE_FAILED",
        "ROLLBACK_IN_PROGRESS",
        "ROLLBACK_COMPLETE",
        "ROLLBACK_FAILED",
    ):
        if not event(source, "STACK_FAILED"):
            log(source, "STACK_FAILED", approval, status=state)
        return {"state": "FAILED"}
    require(state == "CREATE_COMPLETE")
    return {"state": "READY_TO_VERIFY", "stack_id": uid}


def role_absent(region, name):
    try:
        managed.client("iam", region).get_role(RoleName=name)
    except ClientError as exc:
        if exc.response["Error"]["Code"] == "NoSuchEntity":
            return True
        raise
    return False


def deprovision(source, target, approval):
    """Do not grant the platform authority to remove customer resources."""
    if event(source, "PLATFORM_RETIRED"):
        return {"state": "PLATFORM_RETIRED"}
    uid = target["stack_id"]
    if uid or (target["intent"] and not target["rejected"]):
        cf = managed.client("cloudformation", target["region"])
        if not uid:
            recover(cf, source, target, approval)
            # Require review of the recovered physical ID before destruction.
            return {"state": "REVIEW_STACK_ID"}
        stack = describe(cf, target, uid)
        state = stack["StackStatus"]
        if state in ("CREATE_IN_PROGRESS", "ROLLBACK_IN_PROGRESS"):
            return {"state": "WAIT_STACK"}
        if state == "DELETE_IN_PROGRESS":
            return {"state": "DELETING"}
        if state != "DELETE_COMPLETE":
            require(
                state in ("CREATE_COMPLETE", "UPDATE_COMPLETE", "ROLLBACK_COMPLETE")
                and not stack.get("ParentId")
                and not stack.get("RootId")
                and not stack.get("EnableTerminationProtection")
                and not stack.get("RoleARN")
            )
            original = cf.get_template(StackName=uid, TemplateStage="Original")[
                "TemplateBody"
            ]
            if isinstance(original, str):
                original = json.loads(original)
            require(
                digest(original) == target["template"]
                and digest(
                    managed.pairs(stack["Parameters"], "ParameterKey", "ParameterValue")
                )
                == target["parameters"]
            )
            if not event(source, "STACK_DELETE_REQUESTED"):
                check_signature(target, approval)
                cf.delete_stack(
                    StackName=uid, ClientRequestToken="retire-" + source.binding.hex
                )
                log(source, "STACK_DELETE_REQUESTED", approval, stack_id=uid)
            return {"state": "DELETING"}
    if not role_absent(target["region"], target["worker"].split("/")[-1]):
        return {"state": "WORKER_PRESENT"}
    log(source, "PLATFORM_RETIRED", approval, stack_id=uid)
    return {"state": "PLATFORM_RETIRED"}


def check_reader(source, target, approval):
    # Run in an independently authorised read-only customer context. A denial,
    # a missing permission or another account can never count as role removal.
    first = absence_start(source)
    now = timezone.now()
    if not role_absent(target["region"], target["reader"]):
        if first or not event(source, "READER_PRESENT"):
            log(source, "READER_PRESENT", approval)
        return {"state": "READER_PRESENT"}
    check_signature(target, approval)
    if not first:
        log(source, "READER_ABSENT", approval)
        first = absence_start(source)
    until = first.inserted_at + QUIET
    if now < until:
        return {"state": "SESSION_WAIT", "after": until.isoformat()}
    source.grant.state = "revoked"
    source.grant.save(update_fields=["state", "updated_at"])
    source.grant_pending = False
    source.save(update_fields=["grant_pending", "updated_at"])
    log(source, "REVOCATION_VERIFIED", approval, first=str(first.pk))
    record(source.tenant_id, None, "platform", "discovery_revoked")
    return {"state": "REVOKED"}
