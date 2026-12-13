"""Tenant-locked operator workflow. Review never contacts AWS or changes a row."""

import hashlib
import re
from datetime import datetime, timedelta

from api.db_utils import rls_transaction
from api.models import DiscoveryEvent, DiscoverySource
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from data_discovery import lifecycle, managed, registry
from data_discovery.bindings import bindings
from data_discovery.inventory import processing_account
from data_discovery.managed import require
from data_discovery.onboarding import decision, encode, open_seal
from data_discovery.service import audit
from django.conf import settings
from django.utils import timezone

DOMAIN = b"ostya-discovery-automation-v1:"
LIFETIME = timedelta(minutes=30)
QUIET = timedelta(hours=12, minutes=5)


def digest(document):
    return hashlib.sha256(encode(document)).hexdigest()


def event(source, action):
    return (
        DiscoveryEvent.objects.filter(
            tenant_id=source.tenant_id, source=source, action=action
        )
        .order_by("-inserted_at", "-id")
        .first()
    )


def absence_start(source):
    first = event(source, "READER_ABSENT")
    present = event(source, "READER_PRESENT")
    if first and (not present or present.inserted_at < first.inserted_at):
        return first
    return None


def log(source, action, approval, **fields):
    audit(
        source,
        source.grant.actor,
        action,
        approval=digest(approval),
        origin="platform",
        reviewer=hashlib.sha256(
            bytes.fromhex(settings.DISCOVERY_AUTOMATION_PUBLIC_KEY)
        ).hexdigest(),
        **fields,
    )


def grant_terms(source):
    """Use sealed retirement coordinates even after freeze or operator rotation."""
    grant = source.grant
    terms = open_seal(bytes(grant.sealed), "grant")
    require(
        grant.tenant_id == source.tenant_id
        and grant.pk == source.binding
        and terms["binding"] == str(source.binding)
        and terms["tenant"] == str(source.tenant_id)
        and terms["processing"] == processing_account()
        and terms["asset"] == str(source.resource_id)
        and decision(terms) == grant.digest
    )
    return terms


def validate_id(target, stack_id):
    prefix = f"arn:aws:cloudformation:{target['region']}:{target['processing']}:stack/{target['stack']}/"
    require(
        isinstance(stack_id, str)
        and stack_id.startswith(prefix)
        and re.fullmatch("[a-zA-Z0-9-]+", stack_id[len(prefix) :])
    )
    return stack_id


def target_for(source, action, request, template):
    terms = grant_terms(source)
    grant = source.grant
    tenant = source.tenant_id
    previous = registry.latest(tenant, grant)
    target = {
        "operation": action,
        "tenant": str(tenant),
        "binding": str(source.binding),
        "grant": grant.digest,
        "region": terms["region"],
        "processing": terms["processing"],
        "customer": terms["account"],
        "stack": "OstyaDiscovery-" + grant.pk.hex,
        "reader": terms["reader"],
        "worker": terms["worker"],
    }
    if action == "provision":
        release = request["release"]
        doc = managed.verify(tenant, source.binding, release)
        require(
            doc["revision"] == 1
            and doc["stack"] == target["stack"]
            and template
            and digest(template) == doc["template"] == managed.TEMPLATE_SHA256
        )
        if previous:
            require(
                previous.release
                and open_seal(bytes(previous.release), "runtime")["approval"] == release
            )
        else:
            require(
                not lifecycle.unsettled(
                    DiscoverySource.objects.filter(tenant_id=tenant, pk=source.pk)
                )
            )
        intent = event(source, "STACK_CREATE_REQUESTED")
        require(not intent or intent.detail["release"] == digest(release))
        return target | {
            "template": doc["template"],
            "release": digest(release),
            "runtime": doc["runtime"],
            "image": doc["parameters"]["ImageDigest"],
            "timer": doc["parameters"]["TimerState"],
            "release_expires": doc["expires"],
        }

    require(
        action in ("deprovision", "check-reader")
        and grant.state == "revoking"
        and source.grant_pending
        and str(source.binding) not in bindings()
        and not lifecycle.unsettled(
            DiscoverySource.objects.filter(tenant_id=tenant, pk=source.pk)
        )
    )
    tracked = event(source, "STACK_IDENTIFIED")
    stack_id = tracked.detail["stack_id"] if tracked else None
    if previous:
        require(previous.release)
        sealed = open_seal(bytes(previous.release), "runtime")
        plan = sealed["approval"]["plan"]
        require(
            plan["tenant"] == str(tenant)
            and plan["grant"] == grant.digest
            and plan["stack"] == target["stack"]
            and plan["runtime"] == str(previous.pk)
        )
        target["template"] = plan["template"]
        target["parameters"] = digest(plan["parameters"])
        pinned = sealed["stack"]["stack_id"]
        require(not stack_id or stack_id == pinned)
        stack_id = pinned
    target["stack_id"] = validate_id(target, stack_id) if stack_id else None
    intent = event(source, "STACK_CREATE_REQUESTED")
    target["intent"] = str(intent.pk) if intent else None
    target["rejected"] = bool(event(source, "STACK_REJECTED"))
    if intent and not previous:
        target.update(
            template=intent.detail["template"], parameters=intent.detail["parameters"]
        )
    if action == "check-reader":
        complete = event(source, "PLATFORM_RETIRED")
        require(complete and complete.detail["stack_id"] == stack_id)
        target["retirement"] = str(complete.pk)
        observed = absence_start(source)
        target["first_observation"] = str(observed.pk) if observed else None
    return target


def check_signature(target, approval):
    require(
        settings.DISCOVERY_RUNTIME_AUTOMATION is True
        and set(approval) == {"plan", "signature"}
    )
    key = bytes.fromhex(settings.DISCOVERY_AUTOMATION_PUBLIC_KEY)
    require(key != bytes.fromhex(settings.DISCOVERY_RELEASE_PUBLIC_KEY))
    doc = approval["plan"]
    require(encode(doc) == encode(target | {"expires": doc["expires"]}))
    now = timezone.now()
    require(now < datetime.fromisoformat(doc["expires"]) <= now + LIFETIME)
    Ed25519PublicKey.from_public_bytes(key).verify(
        bytes.fromhex(approval["signature"]), DOMAIN + encode(doc)
    )


def execute(tenant, binding, action, request, *, template=None, apply=False):
    """Advance at most one bounded step. No ambient tenant or credential discovery."""
    from data_discovery import stacks

    fields = {"release"} if action == "provision" else set()
    if apply:
        fields.add("approval")
    require(isinstance(request, dict) and set(request) == fields)
    with rls_transaction(str(tenant), using="default"):
        source = managed.locked(tenant, binding)
        target = target_for(source, action, request, template)
        if not apply:
            return target | {"expires": (timezone.now() + LIFETIME).isoformat()}
        approval = request["approval"]
        check_signature(target, approval)
    account = target["customer"] if action == "check-reader" else target["processing"]
    identity = managed.client("sts", target["region"]).get_caller_identity()
    require(identity["Account"] == account)

    # A committed intent survives a lost AWS response. Hold the source lock only
    # for the final authority check and one bounded control-plane step.
    create = False
    if action == "provision":
        with rls_transaction(str(tenant), using="default"):
            source = managed.locked(tenant, binding)
            require(target_for(source, action, request, template) == target)
            check_signature(target, approval)
            if not event(source, "STACK_CREATE_REQUESTED") and not registry.latest(
                tenant, source.grant
            ):
                log(
                    source,
                    "STACK_CREATE_REQUESTED",
                    approval,
                    release=target["release"],
                    template=target["template"],
                    parameters=digest(request["release"]["plan"]["parameters"]),
                )
                create = True
    with rls_transaction(str(tenant), using="default"):
        source = managed.locked(tenant, binding)
        require(target_for(source, action, request, template) == target)
        check_signature(target, approval)
        if action == "provision":
            state = stacks.provision(
                source, target, approval, request["release"], template, create
            )
        elif action == "deprovision":
            state = stacks.deprovision(source, target, approval)
        else:
            state = stacks.check_reader(source, target, approval)
    if state.get("state") == "READY_TO_VERIFY":
        runtime = managed.register(
            tenant, binding, request["release"], expected_stack_id=state["stack_id"]
        )
        return {"state": "VERIFIED", "runtime": str(runtime.pk)}
    return state


def progress(source, grant, *, may_remove=False):
    """Expose lifecycle milestones without approval envelopes or platform coordinates."""
    if grant.state == "approved" and not source.scope.get("runtime"):
        if event(source, "STACK_FAILED") or event(source, "STACK_REJECTED"):
            return {"state": "failed"}
        if event(source, "STACK_CREATE_REQUESTED"):
            return {"state": "creating"}
    if grant.state == "revoked" and event(source, "REVOCATION_VERIFIED"):
        return {"state": "verified"}
    if grant.state != "revoking":
        return None
    if not event(source, "PLATFORM_RETIRED"):
        return {"state": "retiring"}
    first = absence_start(source)
    if first:
        return {
            "state": "session_wait",
            "after": (first.inserted_at + QUIET).isoformat(),
        }
    state = "reader_present" if event(source, "READER_PRESENT") else "remove_reader"
    result = {"state": state}
    if may_remove:
        result["stack"] = "OstyaDiscoveryReader-" + grant.id.hex
    return result
