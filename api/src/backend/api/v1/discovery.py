from api.base_views import BaseRLSViewSet
from api.discovery_models import ACTIVE
from api.models import DiscoveryFinding, DiscoverySource, DiscoveryUnit
from api.rbac.permissions import Permissions
from api.v1.mixins import ProviderVisibilityMixin
from api.v1.serializers import BaseSerializerV1, RLSSerializer
from data_discovery import bindings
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
from django.shortcuts import get_object_or_404
from django_filters.rest_framework import FilterSet
from drf_spectacular.utils import extend_schema, extend_schema_field
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, ValidationError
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
        return report(obj)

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


class Connect(Command):
    binding = serializers.UUIDField()


class Start(Command):
    key = serializers.UUIDField()


class Scan(Start):
    units = serializers.IntegerField(min_value=1, max_value=1000)
    bytes = serializers.IntegerField(min_value=1, max_value=1073741824)
    until = serializers.DateTimeField(required=False)
    hours = serializers.IntegerField(min_value=1, max_value=24)
    seconds = serializers.IntegerField(min_value=120, max_value=1200)
    mode = serializers.ChoiceField(choices=["sample", "full"])
    rule = serializers.ChoiceField(choices=["expected", "clarify", "prohibit"])
    frequency = serializers.ChoiceField(choices=[0, 1, 24])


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
        if self.action in ("validate", "pause", "create"):
            self.required_permissions = [
                Permissions.MANAGE_PROVIDERS,
                Permissions.MANAGE_SCANS,
            ]
        elif self.action == "review":
            self.required_permissions = [Permissions.MANAGE_ACCOUNT]
        elif self.action in ("list", "retrieve"):
            self.required_permissions = []

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            return DiscoverySource.objects.none()
        query = DiscoverySource.objects.filter(
            tenant_id=self.request.tenant_id,
            resource__tenant_id=self.request.tenant_id,
            resource__provider__in=self.get_provider_queryset(),
            resource__provider__connected=True,
        ).select_related("resource__provider")
        return (
            query.select_for_update(of=("self",))
            if self.request.method == "POST"
            else query
        )

    def get_serializer_class(self):
        return {
            "create": Connect,
            "run": Scan,
            "validate": Start,
            "verify": Start,
            "review": Review,
            "units": UnitSerializer,
        }.get(self.action, SourceSerializer)

    @extend_schema(request=Connect, responses={201: SourceSerializer})
    def create(self, request, *_args, **_kwargs):
        key = str(self.command()["binding"])
        b = bindings.bindings().get(key)
        if (
            not b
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

    @extend_schema(request=Start, responses={202: SourceSerializer})
    @action(detail=True, methods=["post"])
    def validate(self, request, pk=None):
        source = self.get_object()
        create_run(
            source, request.user.id, str(self.command()["key"]), intent="validate"
        )
        return self.output(source, 202)

    @extend_schema(request=Scan, responses={202: SourceSerializer})
    @action(detail=True, methods=["post"])
    @transaction.atomic
    def run(self, request, pk=None):
        source = self.get_object()
        settings = self.command()
        from django.utils import timezone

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
        prior = source.runs.filter(key=key).first()
        if prior and (
            prior.actor != request.user.id
            or prior.intent != "scan"
            or any(prior.policy.settings[k] != v for k, v in settings.items())
        ):
            raise ValidationError("Request key conflict.")
        if not prior:
            if source.runs.filter(state__in=ACTIVE).exists() or not source.enabled:
                raise ValidationError("This source is busy or disabled.")
            last = source.policies.order_by("-revision").first()
            policy = (
                last
                if last
                and current_profile(last)
                and all(last.settings[k] == v for k, v in settings.items())
                and (source.schedule == last.id or not settings["frequency"])
                else create_policy(source, request.user.id, settings)
            )
            create_run(source, request.user.id, key, policy)
        return self.output(source, 202)

    @extend_schema(request=None, responses=SourceSerializer)
    @action(detail=True, methods=["post"])
    def pause(self, request, pk=None):
        source = self.get_object()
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
        if row.state in ACTIVE and row.state != "CANCEL_REQUESTED":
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
            DiscoveryFinding.objects.select_for_update(),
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
