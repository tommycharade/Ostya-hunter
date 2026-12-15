"""Resolve one approved revision in a tenant transaction. Resolution never activates it."""

import hashlib
import re
from datetime import timedelta

from api.models import DiscoveryGrant, DiscoverySource, fernet
from architecture_evidence.agent_access import policy_for
from botocore.exceptions import BotoCoreError, ClientError
from data_discovery.access import may_manage_scan
from data_discovery.bindings import approved_scope, bindings, validate_bindings
from data_discovery.inventory import identity, processing_account
from data_discovery.lifecycle import unsettled
from data_discovery.onboarding import decision, encode, fingerprint, open_seal
from data_discovery.operations import controls
from django.conf import settings
from django.core.management.base import CommandError
from django.utils import timezone
from rest_framework.exceptions import ValidationError

UNAVAILABLE = "Discovery runtime unavailable."


def archive(tenant, binding):
    """Attach provenance to retired, already imported evidence. Never read a binding file."""
    policy_for(tenant, lock=True)
    sources = DiscoverySource.objects.filter(tenant_id=tenant, binding=binding)
    source = sources.select_for_update().get()
    if source.grant_pending or unsettled(sources) or source.scope.get("managed"):
        raise CommandError("Complete offboarding before archiving legacy evidence.")
    provenance = encode(
        {"legacy": str(source.binding), "tenant": str(tenant), "source": str(source.pk)}
    )
    key = hashlib.sha256(provenance).hexdigest()
    return DiscoveryGrant.objects.get_or_create(
        tenant_id=tenant,
        source=source,
        defaults={
            "actor": source.actor,
            "revision": 1,
            "state": "historical",
            "fingerprint": key,
            "digest": key,
            "sealed": fernet.encrypt(provenance),
        },
    )[0]


def latest(tenant, grant):
    return grant.runtimes.filter(tenant_id=tenant).order_by("-revision").first()


def healthy(source, runtime):
    now = timezone.now()
    return bool(
        settings.DISCOVERY_MANAGED_EXECUTION is True
        and runtime
        and runtime.release
        and source.controller_seen
        and now - timedelta(seconds=60)
        < source.controller_seen
        <= now
        < runtime.expires
        and source.scope.get("runtime") == str(runtime.id)
        and source.scope.get("digest") == runtime.digest
        and source.scope.get("definition") == runtime.definition
        and source.scope.get("signer")
        == hashlib.sha256(settings.DISCOVERY_RELEASE_PUBLIC_KEY.encode()).hexdigest()
    )


def permitted(source, intent):
    if source.scope.get("kind") == "supabase":
        try:
            binding = bindings().get(str(source.binding))
            return bool(
                source.enabled
                and binding
                and binding["kind"] == "supabase"
                and approved_scope(binding, source.resource) == source.scope
            )
        except (KeyError, OSError, TypeError, ValueError):
            return False
    if not source.scope.get("managed"):
        return source.enabled
    return current_runtime(source) and (
        intent == "validate" or (source.enabled and source.validated)
    )


def current_runtime(source):
    if not source.scope.get("managed"):
        return True
    if getattr(settings, "DISCOVERY_MANAGED_EXECUTION", False) is not True:
        return False
    try:
        grant, _ = authority(source.tenant_id, source.binding)
    except ValidationError:
        return False
    if source.pk != grant.source_id:
        return False
    runtime = latest(source.tenant_id, grant)
    return healthy(source, runtime)


def authority(tenant, binding):
    policy = policy_for(tenant)
    if (
        not policy
        or policy.lifecycle != "active"
        or not policy.discovery.get("enabled")
    ):
        raise ValidationError(UNAVAILABLE)
    grant = (
        DiscoveryGrant.objects.select_related("source__resource__provider")
        .filter(
            tenant_id=tenant,
            pk=binding,
            state="approved",
            source__tenant_id=tenant,
            source__binding=binding,
            source__resource__tenant_id=tenant,
            source__resource__provider__tenant_id=tenant,
            source__resource__provider__connected=True,
            source__resource__provider__is_deleted=False,
        )
        .first()
    )
    if not grant:
        raise ValidationError(UNAVAILABLE)
    terms = open_seal(bytes(grant.sealed), "grant")
    asset = grant.source.resource
    limits = controls(tenant)
    if (
        not may_manage_scan(tenant, grant.actor, asset.provider, "validate")
        or terms["tenant"] != str(tenant)
        or terms["binding"] != str(binding)
        or terms["actor"] != str(grant.actor)
        or terms["revision"] != grant.revision
        or terms["asset"] != str(asset.pk)
        or terms["arn"] != asset.uid
        or terms["provider"] != str(asset.provider_id)
        or identity(asset) != (terms["kind"], terms["name"])
        or terms["processing"] != processing_account()
        or terms["account"] != asset.provider.uid
        or terms["region"] != asset.region
        or terms["retention"] != limits["retention_days"]
        or terms["hold"] != limits["hold"]
        or fingerprint(terms) != grant.fingerprint
        or decision(terms) != grant.digest
    ):
        raise ValidationError(UNAVAILABLE)
    return grant, terms


def resolve(tenant, binding, load):
    """For a trusted verifier. The loader must resolve the exact ARN and immutable version."""
    grant, terms = authority(tenant, binding)
    asset = grant.source.resource
    runtime = latest(tenant, grant)
    if not runtime or runtime.expires <= timezone.now():
        raise ValidationError(UNAVAILABLE)
    location = terms["region"] + ":" + terms["processing"]
    if not (
        re.fullmatch(
            f"arn:aws:secretsmanager:{location}:secret:ostya/discovery/{grant.pk}/controller-[A-Za-z0-9]{{6}}",
            runtime.secret_arn,
        )
        and re.fullmatch("[A-Za-z0-9-]{32,64}", runtime.secret_version)
        and re.fullmatch(
            f"arn:aws:ecs:{location}:cluster/[A-Za-z0-9_-]+", runtime.cluster
        )
        and re.fullmatch(
            f"arn:aws:ecs:{location}:task-definition/[A-Za-z0-9_-]+:[1-9][0-9]*",
            runtime.definition,
        )
        and re.fullmatch(
            f"arn:aws:scheduler:{location}:schedule/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+",
            runtime.schedule,
        )
    ):
        raise ValidationError(UNAVAILABLE)
    try:
        secrets = load(runtime.secret_arn, runtime.secret_version)
        if set(secrets) != {"worker_key", "schedule_key", "locator_key"} or not all(
            isinstance(v, str) for v in secrets.values()
        ):
            raise ValueError
        params = (
            open_seal(bytes(runtime.release), "runtime")["approval"]["plan"][
                "parameters"
            ]
            if runtime.release
            else {}
        )
        b = {
            "timer": params.get("TimerState") == "ENABLED",
            **secrets,
            **{
                k: terms[k]
                for k in (
                    "tenant",
                    "account",
                    "external",
                    "kind",
                    "name",
                    "processing",
                    "region",
                    "revision",
                    "version",
                )
            },
            **{
                k: getattr(runtime, k)
                for k in ("cluster", "machine", "definition", "digest", "schedule")
            },
            "resource": terms["asset"],
            "prefix": terms["selector"],
            "runtime": str(runtime.id),
            "signer": hashlib.sha256(
                settings.DISCOVERY_RELEASE_PUBLIC_KEY.encode()
            ).hexdigest(),
            "label": "Managed source",
            "role": "arn:aws:iam::" + terms["account"] + ":role/" + terms["reader"],
        }
        validate_bindings({str(binding): b})
        approved_scope(b, asset)
        return b
    except (
        BotoCoreError,
        ClientError,
        LookupError,
        TypeError,
        ValueError,
        OSError,
        AttributeError,
    ):
        raise ValidationError(UNAVAILABLE) from None


def load_secret(arn, version):
    """The controller identity reads its own pinned bundle, never provider credentials."""
    import json

    import boto3
    from botocore.config import Config

    api = boto3.client(
        "secretsmanager",
        region_name=arn.split(":")[3],
        config=Config(
            connect_timeout=2, read_timeout=3, retries={"total_max_attempts": 2}
        ),
    )
    result = api.get_secret_value(SecretId=arn, VersionId=version)
    if result["ARN"] != arn or result["VersionId"] != version:
        raise ValueError
    return json.loads(result["SecretString"])


def execution_binding(tenant, binding, revision=None):
    """Require a separately verified and enabled source before requesting secrets."""
    if getattr(settings, "DISCOVERY_MANAGED_EXECUTION", False) is not True:
        raise ValidationError(UNAVAILABLE)
    source = DiscoverySource.objects.filter(
        tenant_id=tenant, binding=binding, scope__managed=True
    ).first()
    if (
        not source
        or (
            not source.enabled
            and not source.runs.filter(
                intent="validate",
                state__in=(
                    "REQUESTED",
                    "PLANNING",
                    "RUNNING",
                    "FINALISING",
                    "CANCEL_REQUESTED",
                ),
            ).exists()
        )
        or (revision and source.scope.get("runtime") != revision)
        or not current_runtime(source)
    ):
        raise ValidationError(UNAVAILABLE)
    b = resolve(tenant, binding, load_secret)
    if approved_scope(b, source.resource) != source.scope:
        raise ValidationError(UNAVAILABLE)
    return b


def callback_route(grant, runtime):
    if grant.tenant_id != runtime.tenant_id or grant.id != runtime.grant_id:
        raise ValidationError(UNAVAILABLE)
    payload = {
        "tenant": str(grant.tenant_id),
        "binding": str(grant.pk),
        "runtime": str(runtime.pk),
    }
    return fernet.encrypt(encode({"route": payload})).decode()


def routed_binding(route, binding):
    """An opaque route selects an RLS context. The signed message still authenticates the worker."""
    from api.db_utils import rls_transaction

    if len(route) > 1024:
        raise ValidationError(UNAVAILABLE)
    data = open_seal(route.encode(), "route")
    if data["binding"] != str(binding):
        raise ValidationError(UNAVAILABLE)
    with rls_transaction(data["tenant"]):
        return execution_binding(data["tenant"], binding, data["runtime"])
