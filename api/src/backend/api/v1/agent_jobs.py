"""Tenant-scoped review catalogue, job status and artifact access."""

from uuid import UUID

from api.base_views import BaseRLSViewSet
from api.exceptions import ConflictException
from api.models import AgentEvent, AgentJob, ArchitectureDesignRevision, Role
from api.rbac.permissions import HasPermissions, Permissions
from api.v1 import action_responses as output
from api.v1.mixins import ProviderVisibilityMixin
from api.v1.serializers import BaseSerializerV1, RLSSerializer
from architecture_evidence import agent_access as access
from architecture_evidence.billing_onboarding import onboard
from architecture_evidence.cost_explorer import KEY as COST_KEY
from architecture_evidence.cost_explorer import METRICS as COST_METRICS
from architecture_evidence.cost_explorer import MODE as COST_MODE
from architecture_evidence.cost_explorer import (
    CostError,
    comparison_months,
    month_to_date_periods,
)
from architecture_evidence.cost_jobs import (
    cancel_cost_job,
    start_cost_job,
    visible_connections,
)
from architecture_evidence.cost_jobs import enabled as cost_enabled
from architecture_evidence.remediation_jobs import (
    cancel_remediation_job,
    start_remediation_job,
)
from architecture_evidence.remediation_scope import (
    KEY as REMEDIATION_KEY,
)
from architecture_evidence.remediation_scope import (
    MODE as REMEDIATION_MODE,
)
from architecture_evidence.remediation_scope import (
    RemediationScopeError,
    resolve_binding,
    source_binding,
)
from architecture_evidence.remediation_transport import settings as remediation_settings
from architecture_evidence.threat_jobs import (
    AGENT_KEY,
    MODE,
    AgentJobConflict,
    cancel_threat_job,
    enabled_for,
    start_threat_job,
)
from architecture_evidence.threat_projection import ProjectionError
from django.db.models import Q
from django.http import HttpResponse, JsonResponse
from django_filters import rest_framework as filters
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.exceptions import (
    NotFound,
    PermissionDenied,
    Throttled,
    ValidationError,
)
from rest_framework.response import Response
from rest_framework_json_api import serializers


class AgentPolicyUpdateSerializer(serializers.Serializer):
    class Meta:
        resource_name = "agent-jobs"

    agent_key = serializers.ChoiceField(choices=access.AGENTS)
    enabled = serializers.BooleanField()
    monthly_limit = serializers.IntegerField(min_value=0, max_value=access.MAX_LIMIT)
    read_roles = serializers.ListField(child=serializers.UUIDField(), max_length=200)
    run_roles = serializers.ListField(child=serializers.UUIDField(), max_length=200)
    download_roles = serializers.ListField(
        child=serializers.UUIDField(), max_length=200
    )


class AgentScopeSerializer(serializers.Serializer):
    design_id = serializers.UUIDField()
    architecture_version_id = serializers.UUIDField()
    baseline_assessment_id = serializers.UUIDField(required=False)
    finding_id = serializers.UUIDField(required=False)


class BillingOnboardingSerializer(serializers.Serializer):
    class Meta:
        resource_name = "agent-jobs"

    provider_id = serializers.UUIDField()
    operation = serializers.ChoiceField(
        choices=["status", "prepare", "verify", "disable"]
    )
    setup = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class CostScopeSerializer(serializers.Serializer):
    connection_id = serializers.UUIDField()
    baseline_month = serializers.CharField(max_length=7, required=False)
    comparison_month = serializers.CharField(max_length=7, required=False)
    period = serializers.ChoiceField(choices=["month_to_date"], required=False)
    metric = serializers.ChoiceField(choices=COST_METRICS)


class AgentJobCreateSerializer(BaseSerializerV1):
    agent_key = serializers.ChoiceField(choices=[AGENT_KEY, REMEDIATION_KEY, COST_KEY])
    mode = serializers.ChoiceField(choices=[MODE, REMEDIATION_MODE, COST_MODE])
    scope = serializers.DictField()

    def validate(self, attrs):
        if set(self.initial_data) - set(self.fields) - {"id", "type"}:
            raise ValidationError("The job request includes unsupported fields.")
        scope = attrs["scope"]
        key = attrs["agent_key"]
        modes = {
            AGENT_KEY: MODE,
            REMEDIATION_KEY: REMEDIATION_MODE,
            COST_KEY: COST_MODE,
        }
        if attrs["mode"] != modes[key]:
            raise ValidationError("Choose the mode supported by this agent.")
        base = {"design_id", "architecture_version_id"}
        if key == COST_KEY:
            required = {"connection_id", "metric"} | (
                {"period"}
                if "period" in scope
                else {"baseline_month", "comparison_month"}
            )
        elif key == REMEDIATION_KEY:
            required = base | {"finding_id"}
        else:
            required = base
        optional = {"baseline_assessment_id"} if key == AGENT_KEY else set()
        if not required <= scope.keys() <= required | optional:
            raise ValidationError("The job scope has missing or unsupported fields.")
        serializer = CostScopeSerializer if key == COST_KEY else AgentScopeSerializer
        validated = serializer(data=scope)
        validated.is_valid(raise_exception=True)
        attrs["scope"] = validated.validated_data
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
    cost_connection_id = serializers.UUIDField(read_only=True)
    has_report = serializers.SerializerMethodField()
    phase = serializers.SerializerMethodField()

    def get_has_report(self, job) -> bool:
        return bool(job.report_version)

    def get_phase(self, job) -> str | None:
        phase = (job.execution or {}).get("phase")
        return phase if phase in ("editor", "validator") else None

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
            "cost_connection_id",
            "state",
            "inserted_at",
            "updated_at",
            "failure_code",
            "termination_status",
            "result",
            "has_report",
            "phase",
        )


class AgentJobsFilter(filters.FilterSet):
    design_id = filters.UUIDFilter(field_name="revision__design_id")
    revision_id = filters.UUIDFilter(field_name="revision_id")
    agent_key = filters.CharFilter(field_name="agent_key")

    class Meta:
        model = AgentJob
        fields = ()


class AgentCatalogueViewSet(BaseRLSViewSet):
    serializer_class = output.AgentEntry
    http_method_names = ["get"]
    filterset_class = None
    resource_name = "agents"

    def get_queryset(self):
        return (
            AgentJob.objects.none() if getattr(self, "swagger_fake_view", False) else ()
        )

    @extend_schema(filters=False, responses={200: output.AgentEntry(many=True)})
    def list(self, request):
        available = enabled_for(request.tenant_id) and access.grants(
            request.tenant_id, self.user_role, AGENT_KEY
        )
        return Response(
            [
                {
                    "type": "agents",
                    "id": AGENT_KEY,
                    "attributes": {
                        "agent_key": AGENT_KEY,
                        "mode": MODE,
                        "available": available,
                        "can_start": available
                        and access.grants(
                            request.tenant_id, self.user_role, AGENT_KEY, "run"
                        ),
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

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        # Reject stale tokens after membership removal, even if a role cleanup is delayed.
        access.actor_role(request.tenant_id, request.user.pk)

    def _get_request_db_alias(self, request):
        # Never serve stale grants from a lagging replica.
        return "default"

    def handle_exception(self, exc):
        if isinstance(exc, Throttled) and getattr(self, "admission_key", None):
            access.record(
                self.request.tenant_id,
                self.request.user.pk,
                self.admission_key,
                "budget_denied",
            )
        return super().handle_exception(exc)

    def _allowed(self, key, action="read"):
        return access.grants(self.request.tenant_id, self.user_role, key, action)

    @extend_schema(
        request=AgentPolicyUpdateSerializer, responses={200: output.AgentPolicyRead()}
    )
    @action(detail=False, methods=["get", "post"])
    def policy(self, request):
        if not self.user_role.manage_account:
            raise PermissionDenied()
        tenant = request.tenant_id
        if request.method == "POST":
            serializer = AgentPolicyUpdateSerializer(data=request.data)
            serializer.is_valid(raise_exception=True)
            if set(request.data) - set(serializer.fields) - {"type"}:
                raise ValidationError("Unexpected policy field.")
            attrs = dict(serializer.validated_data)
            access.configure(tenant, request.user.pk, attrs.pop("agent_key"), attrs)
        policy = access.policy_for(tenant)
        return JsonResponse(
            {
                "data": {
                    "type": "agent-policies",
                    "id": str(tenant),
                    "attributes": {
                        "roles": list(
                            Role.objects.filter(tenant_id=tenant)
                            .order_by("name")
                            .values("id", "name", "manage_scans", "manage_billing")
                        ),
                        "monthly_ceiling": access.organisation_limit(),
                        "monthly_used": access.usage(tenant),
                        "rules": policy.rules if policy else {},
                        "lifecycle": policy.lifecycle if policy else "active",
                        "used": {
                            key: access.usage(tenant, key) for key in access.AGENTS
                        },
                    },
                }
            },
            content_type="application/vnd.api+json",
        )

    @extend_schema(responses={200: output.AgentEventRead(many=True)})
    @action(detail=False, methods=["get"])
    def audit(self, request):
        if not self.user_role.manage_account:
            raise PermissionDenied()
        events = AgentEvent.objects.filter(tenant_id=request.tenant_id).order_by(
            "-inserted_at", "-pk"
        )
        page = self.paginate_queryset(events)
        data = [
            {
                "type": "agent-events",
                "id": str(item.pk),
                "attributes": {
                    "actor_id": item.actor_id,
                    "agent_key": item.agent_key,
                    "job_id": item.job_id,
                    "event": item.event,
                    "units": item.units,
                    "at": item.inserted_at,
                },
            }
            for item in (page if page is not None else events[:100])
        ]
        return JsonResponse({"data": data}, content_type="application/vnd.api+json")

    def retrieve(self, request, *args, **kwargs):
        job = self.get_object()
        access.record(request.tenant_id, request.user.pk, job.agent_key, "read", job.pk)
        return Response(self.get_serializer(job).data)

    def _require_scan_permission(self):
        self.required_permissions = [Permissions.MANAGE_SCANS]
        if not HasPermissions().has_permission(self.request, self):
            raise PermissionDenied()

    def _cost_connections(self):
        return visible_connections(self.request.tenant_id, self.get_provider_queryset())

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            return AgentJob.objects.none()
        providers = self.get_provider_queryset()
        tenant = self.request.tenant_id
        visible_design = Q(
            revision__design__provider__in=providers,
            revision__tenant_id=tenant,
            revision__design__tenant_id=tenant,
            revision__design__provider__connected=True,
        )
        visibility = Q(pk__in=[])
        if self._allowed(AGENT_KEY):
            visibility |= visible_design & Q(agent_key=AGENT_KEY)
        if self._allowed(REMEDIATION_KEY):
            bindings = access.visible_sources(tenant, self.user_role)
            visibility |= visible_design & Q(
                agent_key=REMEDIATION_KEY, source_refs__binding_id__in=bindings
            )
        if self._allowed(COST_KEY):
            visibility |= Q(
                agent_key=COST_KEY, cost_connection__in=self._cost_connections()
            )
        return AgentJob.objects.select_related("revision__design").filter(
            visibility, tenant_id=self.request.tenant_id
        )

    def finalize_response(self, request, response, *args, **kwargs):
        result = super().finalize_response(request, response, *args, **kwargs)
        result["Cache-Control"] = "private, no-store"
        return result

    def _start_cost(self, request, scope, key):
        if not self.user_role.manage_billing:
            raise PermissionDenied()
        if not cost_enabled():
            raise NotFound("Cloud Cost Analyst is unavailable.")
        connection = self._cost_connections().filter(pk=scope["connection_id"]).first()
        if connection is None:
            raise NotFound("The AWS billing connection is unavailable.")
        try:
            current = scope.get("period") == "month_to_date"
            periods = (
                month_to_date_periods()
                if current
                else comparison_months(
                    scope["baseline_month"], scope["comparison_month"]
                )
            )
            job = start_cost_job(
                request.tenant_id,
                request.user.pk,
                connection,
                key,
                periods=periods,
                metric=scope["metric"],
                month_to_date=current,
            )
        except AgentJobConflict as error:
            raise ConflictException(str(error)) from None
        except CostError as error:
            if error.code == "cost-invalid-period":
                raise ValidationError(
                    "Choose two closed billing months in the last year.",
                    code=error.code,
                ) from None
            raise NotFound("The AWS billing connection is unavailable.") from None
        return Response(self.get_serializer(job).data, status=status.HTTP_202_ACCEPTED)

    @extend_schema(
        request=AgentJobCreateSerializer, responses={202: AgentJobSerializer()}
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

        access.require(
            request.tenant_id,
            request.user.pk,
            self.user_role,
            serializer.validated_data["agent_key"],
            "run",
        )
        self.admission_key = serializer.validated_data["agent_key"]
        scope = serializer.validated_data["scope"]
        if serializer.validated_data["agent_key"] == COST_KEY:
            return self._start_cost(request, scope, key)
        self._require_scan_permission()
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

        if serializer.validated_data["agent_key"] == REMEDIATION_KEY:
            try:
                binding = source_binding(
                    request.tenant_id, self.user_role, scope["finding_id"]
                )
                review = resolve_binding(
                    request.tenant_id,
                    self.get_provider_queryset(),
                    binding,
                    revision=revision,
                    finding_id=scope["finding_id"],
                )
                job = start_remediation_job(
                    request.tenant_id,
                    request.user.pk,
                    revision,
                    key,
                    binding,
                    review,
                )
            except RemediationScopeError as error:
                raise NotFound(str(error), code=error.code) from None
            except AgentJobConflict as error:
                raise ConflictException(str(error)) from None
            return Response(
                self.get_serializer(job).data, status=status.HTTP_202_ACCEPTED
            )

        baseline = None
        if baseline_id := scope.get("baseline_assessment_id"):
            baseline = (
                self.get_queryset().filter(pk=baseline_id, agent_key=AGENT_KEY).first()
            )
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

    @extend_schema(
        request=BillingOnboardingSerializer, responses={200: output.CostSetupRead()}
    )
    @action(detail=False, methods=["post"], url_path="cost-onboarding")
    def cost_onboarding(self, request):
        if not cost_enabled():
            raise NotFound()
        if not self.user_role.manage_billing or not self.user_role.manage_providers:
            raise PermissionDenied()
        serializer = BillingOnboardingSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        if set(request.data) - set(serializer.fields) - {"type"}:
            raise ValidationError("Unsupported billing setup fields.")
        inputs = serializer.validated_data
        if inputs["operation"] != "disable":
            access.require(
                request.tenant_id, request.user.pk, self.user_role, COST_KEY, "read"
            )
        result = onboard(request.tenant_id, self.get_provider_queryset(), **inputs)
        access.record(
            request.tenant_id,
            request.user.pk,
            COST_KEY,
            "billing_" + inputs["operation"],
        )
        return JsonResponse(
            {
                "data": {
                    "type": "cost-onboarding",
                    "id": str(inputs["provider_id"]),
                    "attributes": result,
                }
            },
            content_type="application/vnd.api+json",
        )

    @extend_schema(responses={200: output.CostConnectionRead(many=True)})
    @action(detail=False, methods=["get"], url_path="cost-connections")
    def cost_connections(self, request):
        if not cost_enabled() or not self._allowed(COST_KEY):
            raise NotFound("Cloud Cost Analyst is unavailable.")
        connections = (
            self._cost_connections()
            .select_related("provider")
            .order_by("provider__alias", "pk")
        )
        return JsonResponse(
            {
                "data": [
                    {
                        "type": "cost-connections",
                        "id": str(item.pk),
                        "attributes": {
                            "account": item.account,
                            "label": item.provider.alias or item.account,
                        },
                    }
                    for item in connections
                ],
                "meta": {"resource_allocation": "unavailable"},
            },
            content_type="application/vnd.api+json",
        )

    @extend_schema(responses={200: output.RemediationInputRead()})
    @action(detail=False, methods=["get"], url_path="remediation-input")
    def remediation_input(self, request):
        if not self._allowed(REMEDIATION_KEY):
            raise NotFound()
        binding = source_binding(
            request.tenant_id,
            self.user_role,
            request.query_params.get("finding_id"),
            providers=self.get_provider_queryset(),
        )
        if not binding or not remediation_settings():
            raise NotFound("Remediation Engineer is unavailable.")
        try:
            review = resolve_binding(
                request.tenant_id, self.get_provider_queryset(), binding
            )
        except RemediationScopeError as error:
            raise NotFound(str(error), code=error.code) from None
        selected = binding["scope"]
        return JsonResponse(
            {
                "data": {
                    "type": "remediation-inputs",
                    "id": selected["finding_id"],
                    "attributes": {
                        "design_id": binding["design_id"],
                        "revision_id": selected["revision_id"],
                        "review_id": binding["review_id"],
                        "can_start": self._allowed(REMEDIATION_KEY, "run"),
                        "design_name": review.revision.payload["name"],
                        "revision_number": review.revision.number,
                        "check_id": selected["check_id"],
                        "resource_arn": selected["resource_arn"],
                        "repository": selected["repository"],
                        "template_path": selected["template_path"],
                        "base_commit": selected["base_commit"],
                    },
                }
            },
            content_type="application/vnd.api+json",
            headers={"Cache-Control": "private, no-store"},
        )

    @extend_schema(request=None, responses={200: AgentJobSerializer()})
    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        job = self.get_object()
        if job.author_id != request.user.pk and not self.user_role.manage_account:
            raise NotFound("The agent job is unavailable.")
        access.require(
            request.tenant_id, request.user.pk, self.user_role, job.agent_key, "run"
        )
        access.record(
            request.tenant_id, request.user.pk, job.agent_key, "cancel", job.pk
        )
        if job.agent_key == COST_KEY:
            return Response(self.get_serializer(cancel_cost_job(job)).data)
        self._require_scan_permission()
        if job.agent_key == REMEDIATION_KEY:
            return Response(self.get_serializer(cancel_remediation_job(job)).data)
        return Response(
            self.get_serializer(cancel_threat_job(request.tenant_id, job.pk)).data
        )

    @extend_schema(responses={(200, "application/json"): dict})
    @action(detail=True, methods=["get"], url_path="artifact")
    def artifact(self, request, pk=None):
        job = self.get_object()
        access.require(
            request.tenant_id,
            request.user.pk,
            self.user_role,
            job.agent_key,
            "download",
        )
        body = access.artifact_bytes(job)
        access.record(
            request.tenant_id, request.user.pk, job.agent_key, "download", job.pk
        )
        return HttpResponse(
            body,
            content_type="application/json",
            headers={
                "Content-Disposition": f'attachment; filename="agent-{job.pk}.json"',
                "X-Content-Type-Options": "nosniff",
            },
        )
