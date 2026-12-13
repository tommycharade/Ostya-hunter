"""Operator-only signed runtime handoff. No provisioning or provider credentials."""

import hashlib
import json
import re
from datetime import datetime, timedelta
from uuid import UUID, uuid5

import boto3
from api.db_utils import rls_transaction
from api.discovery_models import ACTIVE
from api.models import DiscoveryRuntime, DiscoverySource, fernet
from architecture_evidence.agent_access import policy_for
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from data_discovery import registry
from data_discovery.bindings import approved_scope
from data_discovery.controller import reconcile
from data_discovery.onboarding import encode, open_seal
from data_discovery.service import audit, clear_schedule
from django.conf import settings
from django.utils import timezone
from rest_framework.exceptions import ValidationError

TEMPLATE_SHA256 = "0abf8123e2db78cb5118d4c41e2b8c37adf3bb96f10da5ae387912f5e24e41d1"
PREVIOUS_TEMPLATE = "a46aedc1e05c2cbb07d93adf0a455958c2e0695875286568e1db0d14ce4bcf41"
DOMAIN = b"ostya-discovery-runtime-v1:"
PARAMETERS = {
    "RepositoryName": r"[a-z0-9]+(?:[._/-][a-z0-9]+)*",
    "ImageDigest": r"sha256:[a-f0-9]{64}",
    "ApiOrigin": r"https://[a-z0-9-]+(?:[.][a-z0-9-]+)+",
    "Subnets": r"subnet-(?:[a-f0-9]{8}|[a-f0-9]{17})(?:,subnet-(?:[a-f0-9]{8}|[a-f0-9]{17}))*",
    "SecurityGroup": r"sg-(?:[a-f0-9]{8}|[a-f0-9]{17})",
    "ControllerSuffix": r"[a-zA-Z0-9]{6}",
    **{
        key + "Version": r"[a-zA-Z0-9-]{32,64}"
        for key in ("Worker", "Controller", "Schedule")
    },
}
OUTPUTS = {
    "cluster": "ClusterArn",
    "definition": "TaskDefinition",
    "machine": "StateMachine",
    "schedule": "TimerArn",
}
FAILURES = (
    BotoCoreError,
    ClientError,
    InvalidSignature,
    ValidationError,
    LookupError,
    ValueError,
    TypeError,
    AttributeError,
    OverflowError,
    OSError,
    DiscoverySource.DoesNotExist,
)


def require(ok):
    if not ok:
        raise ValidationError(registry.UNAVAILABLE)


def plan(
    tenant,
    binding,
    parameters,
    expires,
    *,
    revision=None,
    route=None,
    template=TEMPLATE_SHA256,
):
    """Derive all grant-specific fields. Only deployment metadata may be supplied."""
    grant, terms = registry.authority(tenant, binding)
    when = datetime.fromisoformat(expires)
    now = timezone.now()
    require(timezone.is_aware(when) and now < when <= now + timedelta(days=30))
    if revision is None:
        previous = registry.latest(tenant, grant)
        revision = previous.revision + 1 if previous else 1
    rid = uuid5(grant.pk, f"runtime-v1-{revision}")
    if route is None:
        route = registry.callback_route(
            grant, DiscoveryRuntime(id=rid, grant=grant, tenant_id=grant.tenant_id)
        )
    require(
        open_seal(route.encode(), "route")
        == {"tenant": str(tenant), "binding": str(grant.pk), "runtime": str(rid)}
    )
    region = terms["region"]
    account = terms["processing"]
    secrets = (
        f"arn:aws:secretsmanager:{region}:{account}:secret:ostya/discovery/{grant.pk}/"
    )
    patterns = {
        **PARAMETERS,
        "WorkerSecret": secrets + r"worker-[A-Za-z0-9]{6}",
        "ScheduleSecret": secrets + r"schedule-[A-Za-z0-9]{6}",
    }
    if template == TEMPLATE_SHA256:
        parameters = {"TimerState": "DISABLED", **parameters}
        patterns["TimerState"] = "DISABLED|ENABLED"
        if parameters["TimerState"] == "ENABLED":
            require(settings.DISCOVERY_MANAGED_SCHEDULING is True)
    else:
        require(template == PREVIOUS_TEMPLATE and revision is not None)
    require(
        set(parameters) == set(patterns)
        and all(re.fullmatch(pattern, parameters[k]) for k, pattern in patterns.items())
    )
    require(
        len(
            {
                parameters[key + "Version"]
                for key in ("Worker", "Controller", "Schedule")
            }
        )
        == 3
    )
    return {
        "tenant": str(tenant),
        "grant": grant.digest,
        "revision": revision,
        "runtime": str(rid),
        "template": template,
        "account": account,
        "region": region,
        "expires": expires,
        "stack": "OstyaDiscovery-" + grant.pk.hex,
        "worker": terms["worker"],
        "controller": secrets + "controller-" + parameters["ControllerSuffix"],
        "parameters": {
            **parameters,
            "Binding": str(grant.pk),
            "CallbackRoute": route,
            "NamedWorker": "yes",
            "ContentRole": f"arn:aws:iam::{terms['account']}:role/{terms['reader']}",
        },
    }


def verify(tenant, binding, release):
    require(
        settings.DISCOVERY_MANAGED_EXECUTION is True
        and set(release) == {"plan", "signature"}
    )
    document = release["plan"]
    key = Ed25519PublicKey.from_public_bytes(
        bytes.fromhex(settings.DISCOVERY_RELEASE_PUBLIC_KEY)
    )
    key.verify(bytes.fromhex(release["signature"]), DOMAIN + encode(document))
    revision = document["revision"]
    require(type(revision) is int and 0 < revision <= 2147483647)
    params = document["parameters"]
    platform = {k: params[k] for k in (*PARAMETERS, "WorkerSecret", "ScheduleSecret")}
    if document["template"] == TEMPLATE_SHA256:
        platform["TimerState"] = params["TimerState"]
    require(
        document
        == plan(
            tenant,
            binding,
            platform,
            document["expires"],
            revision=revision,
            route=params["CallbackRoute"],
            template=document["template"],
        )
    )
    return document


def client(service, region):
    return boto3.client(
        service,
        region_name=region,
        config=Config(
            connect_timeout=2, read_timeout=4, retries={"total_max_attempts": 2}
        ),
    )


def pairs(items, key, value):
    result = {item[key]: item[value] for item in items}
    require(len(result) == len(items))
    return result


def observe_timer(doc, outputs, expected):
    region, account = doc["region"], doc["account"]
    arn = outputs["TimerArn"]
    match = re.fullmatch(
        f"arn:aws:scheduler:{region}:{account}:schedule/default/([A-Za-z0-9_.-]+)", arn
    )
    require(
        match
        and re.fullmatch(
            f"arn:aws:lambda:{region}:{account}:function:[A-Za-z0-9_-]+",
            outputs["TimerTargetArn"],
        )
        and re.fullmatch(
            f"arn:aws:iam::{account}:role/[A-Za-z0-9+=,.@_-]+", outputs["TimerRoleArn"]
        )
    )
    timer = client("scheduler", region).get_schedule(GroupName="default", Name=match[1])
    require(
        timer["Arn"] == arn
        and timer["State"] == doc["parameters"]["TimerState"]
        and timer["ScheduleExpression"] == expected["ScheduleExpression"]
        and timer["ScheduleExpressionTimezone"] == "UTC"
        and timer["FlexibleTimeWindow"] == {"Mode": "OFF"}
        and not timer.get("StartDate")
        and not timer.get("EndDate")
        and timer["Target"]
        == {
            **expected["Target"],
            "Arn": outputs["TimerTargetArn"],
            "RoleArn": outputs["TimerRoleArn"],
        }
    )


def observe(doc):
    """Compare the original stack, outputs and live workflow to the signed plan."""
    region = doc["region"]
    account = doc["account"]
    cf = client("cloudformation", region)
    prefix = f"arn:aws:cloudformation:{region}:{account}:stack/{doc['stack']}/"
    (stack,) = cf.describe_stacks(StackName=doc["stack"])["Stacks"]
    require(
        stack["StackName"] == doc["stack"]
        and stack["StackId"].startswith(prefix)
        and stack["StackStatus"] in {"CREATE_COMPLETE", "UPDATE_COMPLETE"}
    )
    params = doc["parameters"]
    require(pairs(stack["Parameters"], "ParameterKey", "ParameterValue") == params)
    template = cf.get_template(StackName=stack["StackId"], TemplateStage="Original")[
        "TemplateBody"
    ]
    if isinstance(template, str):
        template = json.loads(template)
    require(hashlib.sha256(encode(template)).hexdigest() == doc["template"])
    outputs = pairs(stack["Outputs"], "OutputKey", "OutputValue")
    require(
        set(outputs) == set(template["Outputs"])
        and outputs["TaskRoleArn"] == doc["worker"]
    )
    for name in ("WorkflowRoleArn", "ExecutionRoleArn"):
        require(
            re.fullmatch(
                f"arn:aws:iam::{account}:role/[A-Za-z0-9+=,.@_-]+", outputs[name]
            )
        )
    require(
        len(
            {outputs[k] for k in ("TaskRoleArn", "ExecutionRoleArn", "WorkflowRoleArn")}
        )
        == 3
    )
    require(
        outputs["ControllerPolicyArn"].startswith(f"arn:aws:iam::{account}:policy/")
    )
    require(
        re.fullmatch(
            f"arn:aws:states:{region}:{account}:stateMachine:[A-Za-z0-9_-]+",
            outputs["StateMachine"],
        )
    )
    live = client("stepfunctions", region).describe_state_machine(
        stateMachineArn=outputs["StateMachine"]
    )
    require(
        live["status"] == "ACTIVE"
        and live["type"] == "STANDARD"
        and live["roleArn"] == outputs["WorkflowRoleArn"]
        and live["stateMachineArn"] == outputs["StateMachine"]
    )
    if doc["template"] == TEMPLATE_SHA256:
        observe_timer(doc, outputs, template["Resources"]["Timer"]["Properties"])
    definition = template["Resources"]["Workflow"]["Properties"]["Definition"]
    task = definition["States"]["Inspect"]["Parameters"]
    task.update(Cluster=outputs["ClusterArn"], TaskDefinition=outputs["TaskDefinition"])
    task["NetworkConfiguration"]["AwsvpcConfiguration"].update(
        SecurityGroups=[params["SecurityGroup"]], Subnets=params["Subnets"].split(",")
    )
    require(json.loads(live["definition"]) == definition)
    return {key: outputs[name] for key, name in OUTPUTS.items()} | {
        "stack_id": stack["StackId"]
    }


def locked(tenant, binding):
    policy_for(tenant, lock=True)
    return DiscoverySource.objects.select_for_update().get(
        tenant_id=tenant, binding=binding, scope__managed=True
    )


def register(tenant, binding, release, *, expected_stack_id=None):
    """Verify before any mutation. Registration cannot initiate a customer read."""
    with rls_transaction(str(tenant)):
        doc = verify(tenant, binding, release)
    actual = observe(doc)
    if expected_stack_id is not None:
        require(actual["stack_id"] == expected_stack_id)
    with rls_transaction(str(tenant)):
        source = locked(tenant, binding)
        verify(tenant, binding, release)
        # A pending automation operation pins the initial plan and the physical
        # stack across both the automated and the existing operator verifier.
        from data_discovery.automation import digest, event

        intent = event(source, "STACK_CREATE_REQUESTED")
        if intent:
            tracked = event(source, "STACK_IDENTIFIED")
            require(
                tracked
                and tracked.detail["stack_id"] == actual["stack_id"]
                and (
                    doc["revision"] != 1 or intent.detail["release"] == digest(release)
                )
            )
        previous = registry.latest(tenant, source.grant)
        if previous and previous.revision == doc["revision"]:
            require(
                previous.release
                and open_seal(bytes(previous.release), "runtime")
                == {"approval": release, "stack": actual}
            )
            return previous
        require(doc["revision"] == (previous.revision + 1 if previous else 1))
        require(not source.runs.filter(state__in=ACTIVE).exists())
        params = doc["parameters"]
        if previous and previous.release:
            prior = open_seal(bytes(previous.release), "runtime")["approval"]["plan"][
                "parameters"
            ]
            require(
                all(
                    prior[k] != params[k]
                    for k in ("ControllerVersion", "WorkerVersion", "ScheduleVersion")
                )
            )
        runtime = DiscoveryRuntime.objects.create(
            tenant_id=tenant,
            grant=source.grant,
            id=UUID(doc["runtime"]),
            revision=doc["revision"],
            **{k: actual[k] for k in OUTPUTS},
            digest=params["ImageDigest"],
            secret_arn=doc["controller"],
            secret_version=params["ControllerVersion"],
            expires=datetime.fromisoformat(doc["expires"]),
            release=fernet.encrypt(
                encode({"runtime": {"approval": release, "stack": actual}})
            ),
        )
        b = registry.resolve(tenant, binding, registry.load_secret)
        source.scope = approved_scope(b, source.resource)
        source.enabled = source.validated = False
        clear_schedule(source, "RUNTIME_REPLACED")
        source.controller_seen = None
        source.save()
        audit(
            source,
            source.grant.actor,
            "RUNTIME_VERIFIED",
            revision=runtime.revision,
            expires=doc["expires"],
        )
        return runtime


def poll(tenant, binding):
    """Re-observe without holding the organisation lock across AWS requests."""
    with rls_transaction(str(tenant)):
        grant, _ = registry.authority(tenant, binding)
        runtime = registry.latest(tenant, grant)
        require(runtime and runtime.release)
        record = open_seal(bytes(runtime.release), "runtime")
        doc = verify(tenant, binding, record["approval"])
    require(observe(doc) == record["stack"])
    bundle = registry.load_secret(runtime.secret_arn, runtime.secret_version)
    with rls_transaction(str(tenant)):
        source = locked(tenant, binding)
        require(source.scope.get("runtime") == str(runtime.pk))

        def pinned(arn, version):
            require(arn == runtime.secret_arn and version == runtime.secret_version)
            return bundle

        b = registry.resolve(tenant, binding, pinned)
        require(approved_scope(b, source.resource) == source.scope)
        source.controller_seen = timezone.now()
        source.save(update_fields=["controller_seen"])
        if source.schedule and b.get("timer"):
            from data_discovery.scheduling import missed

            missed(source)
        return b


def fence(tenant, binding, revision):
    """Only stop the recorded attempt. Never use unverified launch parameters."""
    with rls_transaction(str(tenant)):
        source = locked(tenant, binding)
        if source.scope.get("runtime") != revision:
            return
        clear_schedule(source, "RUNTIME_UNAVAILABLE")
        source.controller_seen = None
        source.enabled = source.validated = False
        source.save(
            update_fields=[
                "controller_seen",
                "schedule",
                "paused_policy",
                "enabled",
                "validated",
                "updated_at",
            ]
        )
        run = source.runs.select_for_update().filter(state__in=ACTIVE).first()
        if not run:
            return
        stopping = run.state == "CANCEL_REQUESTED"
        attempt = run.attempts.order_by("-inserted_at").first()
        if not attempt or attempt.state == "RETRYABLE_FAILURE":
            run.state = "CANCELLED"
            run.finished = timezone.now()
            run.coverage = "NONE"
        else:
            run.state = "CANCEL_REQUESTED"
        if not stopping or run.state != "CANCEL_REQUESTED":
            run.save()
            audit(source, run.actor, run.state, run, reason="RUNTIME_UNAVAILABLE")
        if run.state == "CANCEL_REQUESTED":
            return {**attempt.runtime, "tenant": str(tenant), "drain": True}


def cycle(tenant, binding):
    with rls_transaction(str(tenant)):
        source = DiscoverySource.objects.get(
            tenant_id=tenant, binding=binding, scope__managed=True
        )
        revision = source.scope.get("runtime")
    try:
        b = poll(tenant, binding)
    except FAILURES:
        stop = fence(tenant, binding, revision)
        if stop:
            reconcile(
                binding,
                stop,
                client("stepfunctions", stop["region"]),
                client("ecs", stop["region"]),
            )
        raise ValidationError(registry.UNAVAILABLE) from None
    reconcile(
        binding, b, client("stepfunctions", b["region"]), client("ecs", b["region"])
    )
