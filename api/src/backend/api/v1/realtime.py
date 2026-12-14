"""Read-only coverage for visible, connected AWS providers."""

import time

from api.base_views import BaseRLSViewSet
from api.models import RealtimeConnection
from api.realtime.coverage import matrix
from api.realtime.service import report
from api.v1.mixins import ProviderVisibilityMixin
from django.http import JsonResponse
from drf_spectacular.utils import extend_schema
from rest_framework import serializers


class CoverageSerializer(serializers.Serializer):
    class Meta:
        resource_name = "realtime-coverage"

    qualification = serializers.DictField()
    state = serializers.CharField()
    entitled = serializers.BooleanField()
    label = serializers.CharField()
    team = serializers.CharField()
    revision = serializers.IntegerField()
    refreshed = serializers.IntegerField(allow_null=True)
    regions = serializers.ListField()
    reasons = serializers.ListField()
    globals = serializers.ListField()
    register = serializers.CharField()
    unclassified = serializers.ListField(child=serializers.CharField())


class RealtimeCoverageViewSet(ProviderVisibilityMixin, BaseRLSViewSet):
    http_method_names = ["get"]
    required_permissions = []
    serializer_class = CoverageSerializer

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            return RealtimeConnection.objects.none()
        return RealtimeConnection.objects.filter(
            tenant_id=self.request.tenant_id, provider__in=self.providers()
        )

    def providers(self):
        return (
            self.get_provider_queryset()
            .filter(tenant_id=self.request.tenant_id, provider="aws", connected=True)
            .order_by("id")
        )

    @extend_schema(filters=False, responses=CoverageSerializer(many=True))
    def list(self, request, *args, **kwargs):
        now = int(time.time())
        rows = {c.provider_id: c for c in self.get_queryset()}
        data = []
        for provider in self.providers():
            row = rows.get(provider.pk)
            coverage = (
                report(row, now)
                if row and row.account == provider.uid and row.partition == "aws"
                else matrix({}, {}, [], now)
            )
            data.append(
                {
                    "type": "realtime-coverage",
                    "id": str(provider.pk),
                    "attributes": {
                        "entitled": bool(
                            row
                            and row.account == provider.uid
                            and row.policy.get("entitled") is True
                        ),
                        "label": provider.alias or f"AWS …{provider.uid[-4:]}",
                        **coverage,
                    },
                }
            )
        response = JsonResponse({"data": data}, content_type="application/vnd.api+json")
        response["Cache-Control"] = "private, no-store"
        return response

    @extend_schema(exclude=True)
    def retrieve(self, *args, **kwargs):
        return JsonResponse({"errors": [{"status": "404"}]}, status=404)
