"""Tenant-scoped review catalogue, job status and artifact access."""

from uuid import UUID

from api.base_views import BaseRLSViewSet
from api.exceptions import ConflictException
from api.models import AgentJob, ArchitectureDesignRevision
from api.rbac.permissions import Permissions
from api.v1.mixins import ProviderVisibilityMixin
from api.v1.serializers import BaseSerializerV1, RLSSerializer
from architecture_evidence.threat_jobs import (
    AGENT_KEY,
    MODE,
    AgentJobConflict,
    cancel_threat_job,
    enabled_for,
    start_threat_job,
)
from architecture_evidence.threat_projection import ProjectionError
from architecture_evidence.threat_storage import ThreatStorage
from botocore.exceptions import BotoCoreError, ClientError
from django_filters import rest_framework as filters
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response
from rest_framework_json_api import serializers


class AgentScopeSerializer(serializers.Serializer):
    design_id = serializers.UUIDField()
    architecture_version_id = serializers.UUIDField()
    baseline_assessment_id = serializers.UUIDField(required=False)


class AgentJobCreateSerializer(BaseSerializerV1):
    agent_key = serializers.ChoiceField(choices=[AGENT_KEY])
    mode = serializers.ChoiceField(choices=[MODE])
    scope = AgentScopeSerializer()

    def validate(self, attrs):
        if set(self.initial_data) - set(self.fields) - {"id", "type"}:
            raise ValidationError("The job request includes unsupported fields.")
        if set(self.initial_data["scope"]) - {
            "design_id",
            "architecture_version_id",
            "baseline_assessment_id",
        }:
            raise ValidationError("The review scope includes unsupported fields.")
        return attrs

    class Meta:
        resource_name = "agent-jobs"


class AgentJobSerializer(RLSSerializer):
    design_id = serializers.UUIDField(source="revision.design_id", read_only=True)
    revision_id = serializers.UUIDField(read_only=True)
    source_scan_id = serializers.UUIDField(
        source="revision.design.source_scan_id", read_only=True
    )
    baseline_id = serializers.UUIDField(read_only=True)
    has_report = serializers.SerializerMethodField()

    def get_has_report(self, job) -> bool:
        return bool(job.report_version)

    class Meta:
        model = AgentJob
        fields = (
            "agent_key",
            "mode",
            "design_id",
            "revision_id",
            "revision_digest",
            "snapshot_id",
            "source_scan_id",
            "evidence_time",
            "baseline_id",
            "state",
            "inserted_at",
            "updated_at",
            "failure_code",
            "termination_status",
            "result",
            "has_report",
        )


class AgentJobsFilter(filters.FilterSet):
    design_id = filters.UUIDFilter(field_name="revision__design_id")
    revision_id = filters.UUIDFilter(field_name="revision_id")

    class Meta:
        model = AgentJob
        fields = ()


class AgentCatalogueViewSet(BaseRLSViewSet):
    http_method_names = ["get"]
    filterset_class = None
    resource_name = "agents"

    def get_queryset(self):
        return ()

    @extend_schema(responses={200: dict})
    def list(self, request):
        available = enabled_for(request.tenant_id)
        return Response(
            [
                {
                    "type": "agents",
                    "id": AGENT_KEY,
                    "attributes": {
                        "agent_key": AGENT_KEY,
                        "mode": MODE,
                        "available": available,
                        "can_start": available and self.user_role.manage_scans,
                    },
                }
            ]
        )


class AgentJobViewSet(ProviderVisibilityMixin, BaseRLSViewSet):
    http_method_names = ["get", "post"]
    serializer_class = AgentJobSerializer
    filterset_class = AgentJobsFilter
    ordering = ["-inserted_at"]
    ordering_fields = ["inserted_at"]
    required_permissions = [Permissions.MANAGE_SCANS]

    def set_required_permissions(self):
        self.required_permissions = (
            [] if self.request.method in SAFE_METHODS else [Permissions.MANAGE_SCANS]
        )

    def get_queryset(self):
        return AgentJob.objects.select_related("revision__design").filter(
            tenant_id=self.request.tenant_id,
            revision__design__provider__in=self.get_provider_queryset(),
            revision__design__provider__connected=True,
        )

    @extend_schema(
        request=AgentJobCreateSerializer, responses={202: AgentJobSerializer}
    )
    def create(self, request, *args, **kwargs):
        serializer = AgentJobCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            key = UUID(request.headers.get("Idempotency-Key", ""))
        except ValueError:
            raise ValidationError(
                "Use a UUID Idempotency-Key for the review."
            ) from None

        scope = serializer.validated_data["scope"]
        revision = (
            ArchitectureDesignRevision.objects.select_related("design")
            .filter(
                pk=scope["architecture_version_id"],
                tenant_id=request.tenant_id,
                design_id=scope["design_id"],
                design__provider__in=self.get_provider_queryset(),
                design__provider__connected=True,
            )
            .first()
        )
        if revision is None:
            raise NotFound("The design revision is unavailable.")

        baseline = None
        if baseline_id := scope.get("baseline_assessment_id"):
            baseline = self.get_queryset().filter(pk=baseline_id).first()
            if baseline is None:
                raise NotFound("The comparison assessment is unavailable.")
        try:
            job = start_threat_job(
                request.tenant_id, request.user.pk, revision, key, baseline
            )
        except AgentJobConflict as error:
            raise ConflictException(str(error)) from None
        except ProjectionError as error:
            raise ValidationError(str(error)) from None
        return Response(self.get_serializer(job).data, status=status.HTTP_202_ACCEPTED)

    @extend_schema(request=None, responses={200: AgentJobSerializer})
    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        job = self.get_object()
        if job.author_id != request.user.pk and not self.user_role.manage_account:
            raise NotFound("The review is unavailable.")
        return Response(
            self.get_serializer(cancel_threat_job(request.tenant_id, job.pk)).data
        )

    @extend_schema(responses={303: None})
    @action(detail=True, methods=["get"], url_path="artifact")
    def artifact(self, request, pk=None):
        job = self.get_object()
        if not job.report_version or job.state not in {
            AgentJob.State.PARTIAL,
            AgentJob.State.SUCCEEDED,
        }:
            raise NotFound("The assessment artifact is unavailable.")
        try:
            location = ThreatStorage().report_url(job)
        except (ClientError, BotoCoreError):
            raise NotFound("The assessment artifact is unavailable.") from None
        return Response(
            status=status.HTTP_303_SEE_OTHER,
            headers={"Location": location, "Cache-Control": "private, no-store"},
        )
