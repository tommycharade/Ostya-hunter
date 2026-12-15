"""One authorised projection for the catalogue, focused views and editor."""

from uuid import UUID

from api.base_views import BaseRLSViewSet
from api.db_router import MainRouter
from api.models import ArchitectureSnapshot, Provider, StateChoices, WorkloadIndex
from api.rbac.permissions import Permissions, get_user_roles, roles_have_permissions
from api.v1.mixins import ProviderVisibilityMixin
from api.v1.serializers import BaseSerializerV1
from architecture_evidence.supabase_workloads import include_sources
from architecture_evidence.workload_layout import existing_layout, request_layout
from architecture_evidence.workload_results import projection, public_node
from architecture_evidence.workloads import Catalogue
from data_discovery import access
from django.utils import timezone
from django_filters.rest_framework import FilterSet
from drf_spectacular.utils import extend_schema
from rest_framework.decorators import action
from rest_framework.exceptions import (
    MethodNotAllowed,
    NotFound,
    PermissionDenied,
    ValidationError,
)
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response
from rest_framework_json_api import serializers


class WorkloadFilter(FilterSet):
    class Meta:
        model = WorkloadIndex
        fields = []


class WorkloadSerializer(BaseSerializerV1):
    id = serializers.UUIDField()
    name = serializers.CharField()
    environments = serializers.ListField()
    view = serializers.DictField(required=False)
    totals = serializers.DictField(required=False)

    class JSONAPIMeta:
        resource_name = "workloads"


class LayoutSerializer(BaseSerializerV1):
    key = serializers.CharField(max_length=36)
    revision_id = serializers.RegexField("^[a-f0-9]{64}$")

    class JSONAPIMeta:
        resource_name = "workloads"

    def validate(self, data):
        if set(self.initial_data) - set(self.fields) - {"type", "id"}:
            raise ValidationError("Unexpected parameters.")
        return data


class EditSerializer(LayoutSerializer):
    action = serializers.ChoiceField(
        choices=[
            "confirm",
            "dismiss",
            "remove",
            "rename",
            "rename_environment",
            "split",
            "merge",
            "new_environment",
            "share",
            "move",
            "add",
        ]
    )
    selection = serializers.ListField(
        child=serializers.CharField(max_length=36), default=list, max_length=12000
    )
    name = serializers.CharField(max_length=100, required=False)
    target = serializers.CharField(max_length=36, required=False)
    target_revision = serializers.CharField(max_length=64, required=False)


class WorkloadViewSet(ProviderVisibilityMixin, BaseRLSViewSet):
    serializer_class = WorkloadSerializer
    filterset_class = WorkloadFilter
    http_method_names = ["get", "post"]
    queryset = WorkloadIndex.objects.none()

    def _get_request_db_alias(self, request):
        # As in Discovery, a replica may still have a revoked role or policy.
        return MainRouter.default_db

    def can_read_discovery(self):
        try:
            # Use the same role for provider visibility and the Discovery grant.
            self.user_role = access.require_access(
                self.request.tenant_id, self.request.user.pk, "read"
            )
        except PermissionDenied:
            return False
        return True

    def set_required_permissions(self):
        self.required_permissions = (
            [] if self.request.method in SAFE_METHODS else [Permissions.MANAGE_SCANS]
        )

    def create(self, _request, *_args, **_kwargs):
        raise MethodNotAllowed("POST")

    def catalogue(self, at=None, *, discovery_read=False):
        providers = self.get_provider_queryset().filter(
            tenant_id=self.request.tenant_id, provider="aws", connected=True
        )
        cat = Catalogue(
            self.request.tenant_id, providers.values_list("pk", flat=True), at
        )
        if discovery_read:
            include_sources(cat, self.get_provider_queryset(), at)
        return cat

    def manager(self):
        return roles_have_permissions(
            get_user_roles(self.request.user, self.request.tenant_id),
            [Permissions.MANAGE_SCANS],
        )

    @extend_schema(responses=WorkloadSerializer(many=True))
    def list(self, request):
        cat = self.catalogue(discovery_read=self.can_read_discovery())
        summary = {}
        rows = projection(
            cat,
            self.manager(),
            resource=request.query_params.get("filter[resource]"),
            overview=summary,
        )
        page = self.paginate_queryset(rows)
        data = self.get_serializer(page if page is not None else rows, many=True).data
        if page is None:
            return Response(data)
        response = self.get_paginated_response(data)
        if not rows and not request.query_params.get("filter[resource]"):
            summary["pending"] = not ArchitectureSnapshot.objects.filter(
                tenant_id=request.tenant_id,
                scan__provider_id__in=cat.visible,
                scan__state=StateChoices.COMPLETED,
            ).exists()
        response.data.setdefault("meta", {})["workloads"] = summary
        return response

    @extend_schema(responses=WorkloadSerializer)
    def retrieve(self, request, pk=None):
        raw = request.query_params.get("filter[at]")
        at = serializers.DateTimeField().run_validation(raw) if raw else None
        if at and at > timezone.now():
            raise NotFound()
        discovery_read = self.can_read_discovery()
        cat = self.catalogue(at, discovery_read=discovery_read)
        env = request.query_params.get("filter[environment]")
        row = projection(
            cat, self.manager(), at, pk, env, discovery_read=discovery_read
        )[0]
        if not at and not cat.groups[row["view"]["key"]].get("bound"):
            row["view"]["layout"] = existing_layout(cat, row["view"]["key"])
        return Response(self.get_serializer(row).data)

    @extend_schema(request=LayoutSerializer, responses=WorkloadSerializer)
    @action(detail=True, methods=["post"])
    def layout(self, request, pk=None):
        body = LayoutSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        list(
            Provider.objects.filter(
                tenant_id=request.tenant_id, provider="aws", connected=True
            )
            .order_by("pk")
            .select_for_update()
            .values_list("pk", flat=True)[:1]
        )
        payload = body.validated_data
        result = request_layout(
            self.catalogue(),
            payload["key"],
            pk,
            payload["revision_id"],
            request.user.pk,
        )
        return Response(
            self.get_serializer(
                {"id": pk, "name": "Architect", "environments": [], "view": result}
            ).data
        )

    @extend_schema(request=EditSerializer, responses=WorkloadSerializer)
    @action(detail=True, methods=["post"])
    def edit(self, request, pk=None):
        body = EditSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        # Serialize overlapping decisions, including moves that touch two apps.
        list(
            self.get_provider_queryset()
            .filter(tenant_id=request.tenant_id, provider="aws", connected=True)
            .order_by("pk")
            .select_for_update(of=("self",))
            .values_list("pk", flat=True)
        )
        cat = self.catalogue()
        key = body.validated_data["key"]
        if key not in cat.groups or cat.groups[key]["app"] != pk:
            raise NotFound()
        result = cat.edit(user=request.user.pk, **body.validated_data)
        return Response(
            self.get_serializer(
                {
                    "id": result["app"],
                    "name": result["name"],
                    "environments": [{"key": result["key"]}],
                }
            ).data
        )

    @extend_schema(responses=WorkloadSerializer)
    @action(detail=False, methods=["get"])
    def candidates(self, request):
        cat = self.catalogue()
        query = request.query_params.get("filter[query]", "").casefold().strip()
        choices = [
            public_node(cat, k)
            for k in sorted(cat.allowed)
            if query in cat.nodes[k]["name"].casefold() or query == k
        ]
        page = self.paginate_queryset(choices)
        data = self.get_serializer(
            {
                "id": UUID(int=0),
                "name": "Resources",
                "environments": page if page is not None else choices,
            }
        ).data
        return Response(data)
