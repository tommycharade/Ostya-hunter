from api.base_views import BaseRLSViewSet
from api.db_router import MainRouter
from api.discovery_models import ACTIVE
from api.models import DiscoveryFinding, DiscoverySource, DiscoveryUnit, Role
from api.rbac.permissions import Permissions
from api.v1 import action_responses as output
from api.v1.mixins import ProviderVisibilityMixin
from api.v1.serializers import BaseSerializerV1, RLSSerializer
from architecture_evidence.agent_access import actor_role, policy_for
from data_discovery import (
    access,
    bindings,
    detectors,
    inventory,
    onboarding,
    rule_drafts,
    scheduling,
)
from data_discovery.report import report
from data_discovery.service import (
    audit,
    context,
    create_policy,
    create_run,
    current_profile,
    review,
)
from django.core.exceptions import ObjectDoesNotExist
from django.db import transaction
from django.http import JsonResponse
from django.shortcuts import get_object_or_404
from django_filters.rest_framework import FilterSet
from drf_spectacular.utils import extend_schema, extend_schema_field
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework_json_api import serializers


class SourceFilter(FilterSet):
    class Meta:
        model = DiscoverySource
        fields = ["resource"]


class SourceSerializer(RLSSerializer):
    overview = serializers.SerializerMethodField()

    @extend_schema_field(dict)
    def get_overview(self, obj):
        overview = report(obj)
        rights = getattr(self.context.get("view"), "rights", ())
        if "evidence" not in rights and "review" not in rights:
            for issue in overview["issues"]:
                issue["history"] = []
        for policy in overview["policies"]:
            for key in ("scope", "schedule_request", "operation", "previous"):
                policy.pop(key, None)
        if obj.scope.get("managed"):
            overview["schedule"] = scheduling.overview(obj)
        return overview

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["scope"] = {
            key: value
            for key, value in data["scope"].items()
            if key not in ("authority", "signer")
        }
        if data["scope"].get("managed"):
            from data_discovery.automation import progress
            from data_discovery.registry import healthy, latest
            from django.utils import timezone

            grant = getattr(instance, "grant", None)
            runtime = latest(instance.tenant_id, grant) if grant else None
            if runtime and grant.state == "approved":
                ready = healthy(instance, runtime)
                data["scope"].update(
                    timer=ready and scheduling.available(instance),
                    handoff="returned" if onboarding.returned(instance) else "required",
                    runtime_state="ready"
                    if ready
                    else "expired"
                    if runtime.expires <= timezone.now()
                    else "offline",
                    runtime_expires=runtime.expires.isoformat(),
                )
                if not ready:
                    data["overview"]["schedule"]["next"] = None
                    data["enabled"] = data["validated"] = False
            data["scope"]["setup"] = grant.state if grant else "unavailable"
            if grant:
                view = self.context.get("view")
                transition = progress(
                    instance,
                    grant,
                    may_remove=(
                        getattr(view, "action", None) in ("list", "retrieve")
                        and grant.actor == self.context["request"].user.pk
                        and "configure" in getattr(view, "rights", ())
                    ),
                )
                if transition:
                    data["scope"]["transition"] = transition
            data["scope"]["can_revisit"] = bool(
                grant
                and grant.state == "approved"
                and grant.actor == self.context["request"].user.pk
                and "configure" in getattr(self.context["view"], "rights", ())
            )
        return data

    class Meta:
        model = DiscoverySource
        fields = ("id", "scope", "enabled", "validated", "overview")
        read_only_fields = fields


class Command(BaseSerializerV1):
    class JSONAPIMeta:
        resource_name = "discovery-sources"

    def validate(self, data):
        if set(self.initial_data) - set(self.fields) - {"id", "type"}:
            raise ValidationError("Unexpected parameters.")
        return data


class Grants(Command):
    enabled = serializers.BooleanField()
    read = serializers.ListField(child=serializers.UUIDField())
    configure = serializers.ListField(child=serializers.UUIDField())
    scan = serializers.ListField(child=serializers.UUIDField())
    evidence = serializers.ListField(child=serializers.UUIDField())
    review = serializers.ListField(child=serializers.UUIDField())
    export = serializers.ListField(child=serializers.UUIDField())


class Prepare(Command):
    asset = serializers.UUIDField()
    mode = serializers.ChoiceField(choices=["prefix", "version", "logs"])
    selector = serializers.CharField(
        required=False,
        default="",
        allow_blank=True,
        max_length=1024,
        trim_whitespace=False,
    )
    version = serializers.CharField(
        required=False,
        default="",
        allow_blank=True,
        max_length=256,
        trim_whitespace=False,
    )
    kms = serializers.CharField(
        required=False,
        default="",
        allow_blank=True,
        max_length=160,
        trim_whitespace=False,
    )


class Approve(Command):
    ticket = serializers.CharField(max_length=8192)
    digest = serializers.RegexField(r"^[0-9a-f]{64}$")
    consent = serializers.BooleanField()

    def validate(self, data):
        if self.initial_data.get("consent") is not True:
            raise ValidationError("Approval is required.")
        return super().validate(data)


class Disconnect(Command):
    source = serializers.UUIDField()


def private(payload):
    response = JsonResponse(payload, content_type="application/vnd.api+json")
    response["Cache-Control"] = "private, no-store"
    return response


def setup_response(tenant, attrs):
    return private(
        {"data": {"type": "discovery-setup", "id": str(tenant), "attributes": attrs}}
    )


class Connect(Command):
    binding = serializers.UUIDField()
    kind = serializers.ChoiceField(choices=["supabase"], required=False)


class Start(Command):
    key = serializers.UUIDField()


class Handoff(Start):
    runtime = serializers.UUIDField()


class Complete(Start):
    ticket = serializers.CharField(max_length=4096)
    role = serializers.CharField(max_length=256)


class Pause(Handoff):
    previous = serializers.UUIDField()


class Resume(Pause):
    confirm_schedule = serializers.BooleanField()


class Probe(Start):
    confirm_probe = serializers.BooleanField(required=False)
    runtime = serializers.UUIDField(required=False)


class DraftDetectorCommand(Command):
    description = serializers.CharField(min_length=4, max_length=360)


class TestDetectorCommand(Command):
    definition = serializers.DictField()
    samples = serializers.ListField(
        child=serializers.CharField(max_length=512, trim_whitespace=False),
        min_length=1,
        max_length=12,
    )


class PublishDetectorCommand(TestDetectorCommand):
    previous = serializers.UUIDField(required=False)
    name = serializers.RegexField(r"^[\w][\w .()-]{1,63}$")
    classification = serializers.RegexField(r"^[\w][\w .()-]{1,47}$")
    enabled = serializers.BooleanField()
    confirm = serializers.BooleanField()

    def validate(self, data):
        if (
            self.initial_data.get("confirm") is not True
            or type(self.initial_data.get("enabled")) is not bool
        ):
            raise ValidationError("Confirm the detector status.")
        return super().validate(data)


class Scan(Start):
    detectors = serializers.ListField(
        child=serializers.UUIDField(), max_length=8, required=False
    )

    def validate_detectors(self, value):
        return sorted(str(item) for item in value)

    units = serializers.IntegerField(min_value=1, max_value=1000)
    bytes = serializers.IntegerField(min_value=1, max_value=1073741824)
    until = serializers.DateTimeField(required=False)
    hours = serializers.IntegerField(min_value=1, max_value=24)
    seconds = serializers.IntegerField(min_value=120, max_value=1200)
    mode = serializers.ChoiceField(choices=["sample", "full"])
    rule = serializers.ChoiceField(choices=["expected", "clarify", "prohibit"])
    frequency = serializers.ChoiceField(choices=[0, 1, 24])


class Schedule(Scan):
    runtime = serializers.UUIDField()
    previous = serializers.UUIDField(allow_null=True)
    confirm_schedule = serializers.BooleanField()


class Review(Command):
    action = serializers.ChoiceField(
        choices=["INVESTIGATING", "ASSIGN", "EXCEPTION", "FALSE_POSITIVE", "OPEN"]
    )
    reason = serializers.CharField(max_length=300, min_length=3)
    owner = serializers.CharField(max_length=160, required=False)
    days = serializers.IntegerField(min_value=1, max_value=365, required=False)


class UnitSerializer(RLSSerializer):
    class Meta:
        model = DiscoveryUnit
        fields = ("id", "inserted_at", "result")
        read_only_fields = fields


class DiscoveryViewSet(ProviderVisibilityMixin, BaseRLSViewSet):
    serializer_class = SourceSerializer
    filterset_class = SourceFilter
    http_method_names = ["get", "post"]
    required_permissions = [Permissions.MANAGE_SCANS]

    def set_required_permissions(self):
        if self.action in (
            "validate",
            "pause",
            "handoff",
            "complete",
            "schedule",
            "resume",
            "create",
            "candidates",
            "prepare",
            "approve",
            "approval",
            "disconnect",
            "draft_detector",
            "test_detector",
            "publish_detector",
        ):
            self.required_permissions = [
                Permissions.MANAGE_PROVIDERS,
                Permissions.MANAGE_SCANS,
            ]
        elif self.action == "review":
            self.required_permissions = [Permissions.MANAGE_ACCOUNT]
        elif self.action in ("list", "retrieve", "access", "export", "detectors"):
            self.required_permissions = []

    def _get_request_db_alias(self, request):
        # Never authorise a grant or export from a lagging replica.
        return MainRouter.default_db

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if self.action == "access":
            return
        action_name = {
            "detectors": "read",
            "draft_detector": "configure",
            "test_detector": "configure",
            "publish_detector": "configure",
            "list": "read",
            "retrieve": "read",
            "create": "configure",
            "candidates": "configure",
            "prepare": "configure",
            "approve": "configure",
            "approval": "configure",
            "disconnect": "configure",
            "validate": "configure",
            "pause": "configure",
            "handoff": "configure",
            "complete": "configure",
            "schedule": "configure",
            "resume": "configure",
            "units": "evidence",
            "run": "scan",
            "cancel": "scan",
            "verify": "scan",
            "posture": "scan",
            "review": "review",
            "export": "export",
        }.get(self.action)
        self.user_role = access.require_access(
            request.tenant_id,
            request.user.pk,
            action_name,
            lock=request.method == "POST",
        )

        self.rights = access.capabilities(policy_for(request.tenant_id), self.user_role)

    @extend_schema(request=Grants, responses={200: output.DiscoveryAccessRead()})
    @action(detail=False, methods=["get", "post"])
    def access(self, request):
        tenant = request.tenant_id
        role = actor_role(tenant, request.user.pk)
        if request.method == "POST":
            if not role.manage_account:
                raise PermissionDenied()
            policy = access.configure(tenant, request.user.pk, self.command())
        else:
            policy = policy_for(tenant)
        attrs = {"rights": access.capabilities(policy, role)}
        if role.manage_account:
            attrs.update(
                roles=list(
                    Role.objects.filter(tenant_id=tenant)
                    .order_by("name")
                    .values(
                        "id",
                        "name",
                        "manage_scans",
                        "manage_providers",
                        "manage_account",
                    )
                ),
                rules=policy.discovery if policy else {},
                frozen=bool(policy and policy.lifecycle != "active"),
            )
        return JsonResponse(
            {
                "data": {
                    "type": "discovery-access",
                    "id": str(tenant),
                    "attributes": attrs,
                }
            },
            content_type="application/vnd.api+json",
        )

    @extend_schema(responses={200: output.DiscoveryDetectorRead(many=True)})
    @action(detail=False, methods=["get"])
    def detectors(self, request):
        if not {"configure", "scan"}.intersection(self.rights):
            raise PermissionDenied()
        return private(
            {
                "data": detectors.library(
                    request.tenant_id, "configure" in self.rights
                ),
                "meta": {"tenant": str(request.tenant_id)},
            }
        )

    @extend_schema(
        request=DraftDetectorCommand,
        responses={200: output.DiscoveryDetectorDraftRead()},
    )
    @action(detail=False, methods=["post"], url_path="draft-detector")
    def draft_detector(self, request):
        fields = self.command()
        try:
            draft = rule_drafts.suggest(fields["description"])
        except ValueError:
            raise ValidationError(
                "Describe a single identifier or quoted phrase."
            ) from None
        return private(
            {
                "data": {
                    "type": "discovery-detector-drafts",
                    "id": str(request.tenant_id),
                    "attributes": draft,
                }
            }
        )

    @extend_schema(
        request=TestDetectorCommand, responses={200: output.DiscoveryDetectorTestRead()}
    )
    @action(detail=False, methods=["post"], url_path="test-detector")
    def test_detector(self, request):
        result = detectors.test_rule(**self.command())
        return private(
            {
                "data": {
                    "type": "discovery-detector-tests",
                    "id": str(request.tenant_id),
                    "attributes": result,
                }
            }
        )

    @extend_schema(
        request=PublishDetectorCommand, responses={201: output.DiscoveryDetectorRead()}
    )
    @action(detail=False, methods=["post"], url_path="publish-detector")
    @transaction.atomic
    def publish_detector(self, request):
        result = detectors.publish(request.tenant_id, request.user.pk, self.command())
        response = private({"data": result, "meta": {"tenant": str(request.tenant_id)}})
        response.status_code = 201
        return response

    @extend_schema(responses=SourceSerializer(many=True))
    @action(detail=False, methods=["get"])
    def export(self, request):
        return self.list(request)

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            return DiscoverySource.objects.none()
        query = (
            DiscoverySource.objects.filter(
                tenant_id=self.request.tenant_id,
                resource__tenant_id=self.request.tenant_id,
                resource__provider__in=self.get_provider_queryset(),
                resource__provider__connected=True,
            )
            .select_related("resource__provider", "grant")
            .defer("grant__sealed")
        )
        return (
            query.select_for_update(of=("self",))
            if self.request.method == "POST"
            else query
        )

    def get_serializer_class(self):
        return {
            "draft_detector": DraftDetectorCommand,
            "test_detector": TestDetectorCommand,
            "publish_detector": PublishDetectorCommand,
            "access": Grants,
            "create": Connect,
            "prepare": Prepare,
            "approve": Approve,
            "disconnect": Disconnect,
            "run": Scan,
            "handoff": Handoff,
            "complete": Complete,
            "schedule": Schedule,
            "resume": Resume,
            "pause": Pause,
            "validate": Probe,
            "verify": Start,
            "review": Review,
            "units": UnitSerializer,
        }.get(self.action, SourceSerializer)

    @extend_schema(responses={200: output.DiscoveryCandidateRead(many=True)})
    @action(detail=False, methods=["get"])
    def candidates(self, request):
        return private(
            inventory.candidates(
                request.tenant_id, self.get_provider_queryset(), request.query_params
            )
        )

    @extend_schema(request=Prepare, responses={200: output.DiscoveryPreparationRead()})
    @action(detail=False, methods=["post"])
    def prepare(self, request):
        data = onboarding.prepare(
            request.tenant_id,
            self.get_provider_queryset(),
            request.user.pk,
            self.command(),
        )
        return setup_response(request.tenant_id, data)

    @extend_schema(request=Approve, responses={200: output.DiscoveryStateRead()})
    @action(detail=False, methods=["post"])
    @transaction.atomic
    def approve(self, request):
        data = onboarding.approve(
            request.tenant_id,
            self.get_provider_queryset(),
            request.user.pk,
            self.command(),
        )
        return setup_response(request.tenant_id, data)

    @extend_schema(responses={200: output.DiscoveryApprovalRead()})
    @action(detail=True, methods=["get"])
    def approval(self, request, pk=None):
        return setup_response(
            request.tenant_id, onboarding.approval(self.get_object(), request.user.pk)
        )

    @extend_schema(request=Handoff, responses={200: output.DiscoveryHandoffRead()})
    @action(detail=True, methods=["post"])
    @transaction.atomic
    def handoff(self, request, pk=None):
        return setup_response(
            request.tenant_id,
            onboarding.handoff(self.get_object(), request.user.pk, self.command()),
        )

    @extend_schema(request=Complete, responses={200: output.DiscoveryCompletionRead()})
    @action(detail=True, methods=["post"])
    @transaction.atomic
    def complete(self, request, pk=None):
        return setup_response(
            request.tenant_id,
            onboarding.handoff(self.get_object(), request.user.pk, self.command()),
        )

    @extend_schema(request=Disconnect, responses={200: output.DiscoveryStateRead()})
    @action(detail=False, methods=["post"])
    @transaction.atomic
    def disconnect(self, request):
        data = onboarding.disconnect(
            request.tenant_id,
            self.get_queryset(),
            request.user.pk,
            self.command()["source"],
        )
        return setup_response(request.tenant_id, data)

    @extend_schema(request=Connect, responses={201: SourceSerializer})
    def create(self, request, *_args, **_kwargs):
        command = self.command()
        key = str(command["binding"])
        b = bindings.bindings().get(key)
        if (
            not b
            or ("kind" in command and command["kind"] != b["kind"])
            or b["tenant"] != str(request.tenant_id)
            or not self.get_provider_queryset()
            .filter(
                resource__id=b["resource"], connected=True, tenant_id=request.tenant_id
            )
            .exists()
        ):
            raise NotFound()
        try:
            source = bindings.register(key, b)
        except (ValueError, ObjectDoesNotExist):
            raise ValidationError("Approved binding needs to be refreshed.") from None
        audit(source, request.user.id, "REGISTERED")
        return self.output(source, 201)

    def command(self):
        form = self.get_serializer(data=self.request.data)
        form.is_valid(raise_exception=True)
        return dict(form.validated_data)

    def output(self, source, status=200):
        return Response(
            SourceSerializer(source, context=self.get_serializer_context()).data,
            status=status,
        )

    @extend_schema(request=Probe, responses={202: SourceSerializer})
    @action(detail=True, methods=["post"])
    def validate(self, request, pk=None):
        source = self.get_object()
        fields = self.command()
        create_run(
            source,
            request.user.id,
            str(fields["key"]),
            intent="validate",
            probe=fields.get("runtime")
            if fields.get("confirm_probe") is True
            else None,
        )
        return self.output(source, 202)

    @extend_schema(request=Scan, responses={202: SourceSerializer})
    @action(detail=True, methods=["post"])
    @transaction.atomic
    def run(self, request, pk=None):
        source = self.get_object()
        settings = self.command()
        from django.utils import timezone

        if source.scope["kind"] == "supabase" and (
            settings["frequency"]
            or settings["mode"] != "full"
            or settings["bytes"] > 16777216
        ):
            raise ValidationError("Choose a one-off Supabase scan of at most 16 MiB.")
        if source.scope.get("managed") and settings["frequency"]:
            raise ValidationError(
                "Save a recurring schedule separately from an immediate scan."
            )
        if settings["frequency"] or (
            source.schedule and not source.scope.get("managed")
        ):
            access.require_access(request.tenant_id, request.user.pk, "configure")
        if "until" in settings:
            if (
                source.scope["kind"] != "logs"
                or settings["frequency"]
                or settings["until"] > timezone.now()
            ):
                raise ValidationError(
                    "Fixed windows require a past time and a one-off log scan."
                )
            settings["until"] = settings["until"].isoformat()
        else:
            settings["until"] = None
        key = str(settings.pop("key"))
        if not settings.get("detectors"):
            settings.pop("detectors", None)
        prior = source.runs.filter(key=key).first()
        if prior and (
            prior.actor != request.user.id
            or prior.intent != "scan"
            or prior.policy.settings.get("detectors", [])
            != settings.get("detectors", [])
            or any(prior.policy.settings.get(k) != v for k, v in settings.items())
        ):
            raise ValidationError("Request key conflict.")
        if not prior:
            # Replaying a completed request must not reselect a newer revision.
            if settings.get("detectors"):
                detectors.selected(
                    request.tenant_id, settings["detectors"], latest=True
                )
            if source.runs.filter(state__in=ACTIVE).exists() or not source.enabled:
                raise ValidationError("This source is busy or disabled.")
            last = source.policies.order_by("-revision").first()
            policy = (
                last
                if last
                and last.settings.get("scope") == source.scope
                and current_profile(last)
                and last.settings.get("detectors", []) == settings.get("detectors", [])
                and all(last.settings.get(k) == v for k, v in settings.items())
                and (source.schedule == last.id or not settings["frequency"])
                else create_policy(source, request.user.id, settings)
            )
            create_run(source, request.user.id, key, policy)
        return self.output(source, 202)

    def edit_schedule(self, request):
        source = self.get_object()
        data = self.command()
        if self.action != "pause" and request.data.get("confirm_schedule") is not True:
            raise ValidationError("Explicit schedule confirmation required.")
        scheduling.schedule(source, request.user.pk, self.action, data)
        return self.output(source)

    @extend_schema(request=Schedule, responses=SourceSerializer)
    @action(detail=True, methods=["post"])
    @transaction.atomic
    def schedule(self, request, pk=None):
        return self.edit_schedule(request)

    @extend_schema(request=Resume, responses=SourceSerializer)
    @action(detail=True, methods=["post"])
    @transaction.atomic
    def resume(self, request, pk=None):
        return self.edit_schedule(request)

    @extend_schema(request=Pause, responses=SourceSerializer)
    @action(detail=True, methods=["post"])
    @transaction.atomic
    def pause(self, request, pk=None):
        source = self.get_object()
        if source.scope.get("managed"):
            return self.edit_schedule(request)
        source.schedule = None
        source.save()
        audit(source, request.user.id, "SCHEDULE_PAUSED")
        return self.output(source)

    @extend_schema(request=None, responses=SourceSerializer)
    @action(
        detail=True, methods=["post"], url_path=r"runs/(?P<run>[a-f0-9-]{36})/cancel"
    )
    def cancel(self, request, pk=None, run=None):
        source = self.get_object()
        row = get_object_or_404(source.runs.select_for_update(), id=run)
        if row.state in ACTIVE and source.scope.get("kind") == "supabase":
            from data_discovery.supabase import close

            close(
                row,
                row.attempts.filter(tenant_id=source.tenant_id).first(),
                "CANCELLED",
                {"reason": "CANCELLED"},
            )
        elif row.state in ACTIVE and row.state != "CANCEL_REQUESTED":
            row.state = "CANCEL_REQUESTED"
            row.save()
            audit(source, request.user.id, row.state, row)
        return self.output(source)

    @extend_schema(responses=UnitSerializer(many=True))
    @action(detail=True, methods=["get"], url_path=r"runs/(?P<run>[a-f0-9-]{36})/units")
    def units(self, request, pk=None, run=None):
        row = get_object_or_404(self.get_object().runs, id=run)
        query = DiscoveryUnit.objects.filter(
            tenant_id=request.tenant_id, attempt__run=row
        ).order_by("inserted_at", "id")
        page = self.paginate_queryset(query)
        return self.get_paginated_response(self.get_serializer(page, many=True).data)

    def issue(self, source, pk):
        return get_object_or_404(
            # The runtime can read immutable policies but cannot lock them for update.
            DiscoveryFinding.objects.select_for_update(of=("self",)),
            policy__source=source,
            tenant_id=source.tenant_id,
            id=pk,
        )

    @extend_schema(request=Review, responses=SourceSerializer)
    @action(
        detail=True,
        methods=["post"],
        url_path=r"findings/(?P<issue>[a-f0-9-]{36})/review",
    )
    def review(self, request, pk=None, issue=None):
        source = self.get_object()
        review(self.issue(source, issue), request.user.id, **self.command())
        return self.output(source)

    @extend_schema(request=Start, responses={202: SourceSerializer})
    @action(
        detail=True,
        methods=["post"],
        url_path=r"findings/(?P<issue>[a-f0-9-]{36})/verify",
    )
    def verify(self, request, pk=None, issue=None):
        source = self.get_object()
        finding = self.issue(source, issue)
        if finding.policy.settings["mode"] == "sample":
            raise ValidationError("Use a full scan to verify a sampled source.")
        create_run(
            source,
            request.user.id,
            str(self.command()["key"]),
            finding.policy,
            intent="verify",
            issue=finding,
        )
        return self.output(source, 202)

    @extend_schema(request=None, responses=SourceSerializer)
    @action(
        detail=True,
        methods=["post"],
        url_path=r"findings/(?P<issue>[a-f0-9-]{36})/posture",
    )
    def posture(self, request, pk=None, issue=None):
        source = self.get_object()
        finding = self.issue(source, issue)
        fresh = context(source)
        old = finding.last_run.context
        corrected = (
            old["exposure"] == "PUBLIC"
            and fresh["exposure"] == "CHECK_PASSED"
            and fresh["posture"]["at"] > finding.last_seen.isoformat()
        )
        audit(
            source,
            request.user.id,
            "EXPOSURE_CORRECTED" if corrected else "EXPOSURE_UNCONFIRMED",
            finding.last_run,
            finding,
            evidence=fresh.get("posture"),
        )
        return self.output(source)
