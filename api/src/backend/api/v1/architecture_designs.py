"""Tenant-scoped editable architecture and its immutable revision history."""

import uuid

from api.base_views import BaseRLSViewSet
from api.db_utils import rls_transaction
from api.exceptions import ConflictException
from api.filters import ArchitectureDesignFilter, ArchitectureProfileFilter
from api.models import ArchitectureDesign, ArchitectureProfile
from api.rbac.permissions import Permissions
from api.v1.mixins import ProviderVisibilityMixin
from api.v1.serializers import (
    ArchitectureDesignRevisionCreateSerializer,
    ArchitectureDesignRevisionSerializer,
    ArchitectureDesignRunCreateSerializer,
    ArchitectureDesignRunSerializer,
    ArchitectureDesignSerializer,
    ArchitectureProfileSerializer,
)
from architecture_evidence.contract import EvidenceContractError, content_digest
from architecture_evidence.design_runs import cancel_design_run, start_design_run
from architecture_evidence.designs import DesignRevisionConflict, revise_design
from django.db import IntegrityError
from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.exceptions import MethodNotAllowed, NotFound, ValidationError
from rest_framework.permissions import SAFE_METHODS
from rest_framework.response import Response


class ArchitectureDesignViewSet(ProviderVisibilityMixin, BaseRLSViewSet):
    serializer_class = ArchitectureDesignSerializer
    filterset_class = ArchitectureDesignFilter
    http_method_names = ["get", "post"]
    required_permissions = [Permissions.MANAGE_SCANS]
    ordering_fields = ["updated_at", "id"]
    ordering = ["-updated_at", "-id"]

    def set_required_permissions(self):
        self.required_permissions = (
            [] if self.request.method in SAFE_METHODS else [Permissions.MANAGE_SCANS]
        )

    def get_queryset(self):
        return ArchitectureDesign.objects.filter(
            provider__in=self.get_provider_queryset(),
            provider__connected=True,
        )

    def create(self, request, *_, **__):
        raise MethodNotAllowed("POST")

    def get_serializer_class(self):
        if self.action == "revisions" and self.request.method == "POST":
            return ArchitectureDesignRevisionCreateSerializer
        if self.action in {"revisions", "revision"}:
            return ArchitectureDesignRevisionSerializer
        if self.action == "run_start":
            return ArchitectureDesignRunCreateSerializer
        if self.action == "run_detail":
            return ArchitectureDesignRunSerializer
        return super().get_serializer_class()

    @extend_schema(
        methods=["GET"], responses=ArchitectureDesignRevisionSerializer(many=True)
    )
    @extend_schema(
        methods=["POST"],
        request=ArchitectureDesignRevisionCreateSerializer,
        responses={201: ArchitectureDesignRevisionSerializer},
    )
    @action(detail=True, methods=["get", "post"])
    def revisions(self, request, pk=None):
        design = self.get_object()
        if request.method == "GET":
            history = design.revisions.order_by("-number")
            page = self.paginate_queryset(history)
            rows = self.get_serializer(
                page if page is not None else history, many=True
            ).data
            return (
                self.get_paginated_response(rows)
                if page is not None
                else Response(rows)
            )
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            revision = revise_design(
                request.tenant_id,
                design.pk,
                request.user.id,
                **serializer.validated_data,
            )
        except DesignRevisionConflict as error:
            raise ConflictException(str(error)) from None
        except EvidenceContractError as error:
            raise ValidationError(str(error)) from None
        output = ArchitectureDesignRevisionSerializer(
            revision, context=self.get_serializer_context()
        )
        return Response(output.data, status=status.HTTP_201_CREATED)

    @extend_schema(responses=ArchitectureDesignRevisionSerializer)
    @action(
        detail=True,
        methods=["get"],
        url_path=r"revisions/(?P<revision_id>[a-f0-9-]{36})",
    )
    def revision(self, request, pk=None, revision_id=None):
        design = self.get_object()
        try:
            identity = uuid.UUID(revision_id)
        except ValueError:
            raise NotFound("Design revision is unavailable.") from None
        revision = design.revisions.filter(
            pk=identity, tenant_id=request.tenant_id
        ).first()
        if not revision or content_digest(revision.payload) != revision.digest:
            raise NotFound("Design revision is unavailable.")
        return Response(self.get_serializer(revision).data)

    @extend_schema(
        request=ArchitectureDesignRunCreateSerializer,
        responses={202: ArchitectureDesignRunSerializer},
    )
    @action(detail=True, methods=["post"], url_path="runs")
    def run_start(self, request, pk=None):
        design = self.get_object()
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        try:
            run = start_design_run(
                request.tenant_id,
                design.pk,
                request.user.id,
                data["base_revision"],
                data["message"],
                data.get("profile_choice"),
            )
        except DesignRevisionConflict as error:
            raise ConflictException(str(error)) from None
        except EvidenceContractError as error:
            raise ValidationError(str(error)) from None
        response = ArchitectureDesignRunSerializer(
            run, context=self.get_serializer_context()
        )
        return Response(response.data, status=status.HTTP_202_ACCEPTED)

    @extend_schema(responses=ArchitectureDesignRunSerializer)
    @action(
        detail=True, methods=["get", "post"], url_path=r"runs/(?P<run_id>[a-f0-9-]{36})"
    )
    def run_detail(self, request, pk=None, run_id=None):
        design = self.get_object()
        try:
            identity = uuid.UUID(run_id)
        except ValueError:
            raise NotFound("Design request is unavailable.") from None
        run = design.runs.filter(tenant_id=request.tenant_id, pk=identity).first()
        if not run:
            raise NotFound("Design request is unavailable.")
        if request.method == "POST":
            cancel_design_run(request.tenant_id, run.pk)
            run.refresh_from_db()
        return Response(self.get_serializer(run).data)


class ArchitectureProfileViewSet(BaseRLSViewSet):
    serializer_class = ArchitectureProfileSerializer
    filterset_class = ArchitectureProfileFilter
    http_method_names = ["get", "post", "patch"]
    required_permissions = [Permissions.MANAGE_PROVIDERS]
    ordering = ["cloud", "name"]

    def get_queryset(self):
        return ArchitectureProfile.objects.filter(tenant_id=self.request.tenant_id)

    def set_required_permissions(self):
        self.required_permissions = (
            []
            if self.request.method in SAFE_METHODS
            else [Permissions.MANAGE_PROVIDERS]
        )

    def _write_profile(self, serializer):
        tenant = self.request.tenant_id
        current = serializer.instance
        try:
            with rls_transaction(tenant):
                if current is not None:
                    current = ArchitectureProfile.objects.select_for_update().get(
                        pk=current.pk, tenant_id=tenant
                    )
                    serializer.instance = current
                cloud = serializer.validated_data.get("cloud") or current.cloud
                if serializer.validated_data.get("is_default"):
                    ArchitectureProfile.objects.filter(
                        tenant_id=tenant, cloud=cloud, is_default=True
                    ).exclude(pk=current.pk if current else None).update(
                        is_default=False
                    )
                serializer.save(
                    tenant_id=tenant, version=current.version + 1 if current else 1
                )
        except IntegrityError:
            raise ConflictException(
                "A profile with this name or default already exists."
            ) from None

    def perform_create(self, serializer):
        self._write_profile(serializer)

    def perform_update(self, serializer):
        self._write_profile(serializer)
