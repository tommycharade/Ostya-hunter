"""Ostya alert rule management and per-member inbox."""

from uuid import uuid4

from api import alerting
from api.base_views import BaseRLSViewSet
from api.models import AlertNotice, AlertRule
from api.rbac.permissions import Permissions
from api.v1.serializers import BaseSerializerV1, RLSSerializer
from django.http import JsonResponse
from django.utils import timezone
from django_filters.rest_framework import BooleanFilter, CharFilter, FilterSet
from drf_spectacular.utils import extend_schema, extend_schema_field
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework_json_api import serializers


def resource(kind, attrs):
    return {"id": str(uuid4()), "type": kind, "attributes": attrs}


def result(data):
    return JsonResponse({"data": data}, content_type="application/vnd.api+json")


class RuleFilter(FilterSet):
    search = CharFilter(field_name="name", lookup_expr="icontains")

    class Meta:
        model = AlertRule
        fields = ["enabled", "trigger"]


class RuleRead(RLSSerializer):
    recipient_emails = serializers.SerializerMethodField()
    schema_version = serializers.SerializerMethodField()

    @extend_schema_field(list[str])
    def get_recipient_emails(self, obj):
        return sorted(obj.recipients.values())

    @extend_schema_field(int)
    def get_schema_version(self, obj):
        return 1

    class Meta:
        model = AlertRule
        fields = (
            "id",
            "name",
            "description",
            "trigger",
            "enabled",
            "condition",
            "recipient_emails",
            "schema_version",
            "inserted_at",
            "updated_at",
        )
        read_only_fields = fields


class Input(BaseSerializerV1):
    def validate(self, data):
        if set(self.initial_data) - set(self.fields) - {"id", "type"}:
            raise ValidationError("Unknown alert fields.")
        return data


class Seed(Input):
    filter_bag = serializers.DictField()

    class JSONAPIMeta:
        resource_name = "alert-rule-seedings"


class Preview(Input):
    condition = serializers.DictField()

    class JSONAPIMeta:
        resource_name = "alert-rule-previews"


class RuleCreate(Input):
    name = serializers.CharField(max_length=120)
    description = serializers.CharField(
        max_length=2000, allow_blank=True, required=False
    )
    enabled = serializers.BooleanField(required=False)
    trigger = serializers.ChoiceField(
        choices=AlertRule._meta.get_field("trigger").choices
    )
    condition = serializers.DictField()
    recipient_emails = serializers.ListField(
        child=serializers.EmailField(), required=False, max_length=50
    )
    slack_channels = serializers.ListField(required=False, max_length=0)
    schema_version = serializers.ChoiceField(choices=[1], required=False)

    class JSONAPIMeta:
        resource_name = "alert-rules"


class RuleUpdate(RuleCreate):
    pass


class AlertRuleViewSet(BaseRLSViewSet):
    required_permissions = [Permissions.MANAGE_ALERTS]
    serializer_class = RuleRead
    filterset_class = RuleFilter
    http_method_names = ["get", "post", "patch", "delete"]
    ordering_fields = ["inserted_at", "updated_at", "name", "enabled", "trigger"]
    ordering = ["-inserted_at", "id"]

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            return AlertRule.objects.none()
        self.allowed()
        qs = AlertRule.objects.filter(
            tenant_id=self.request.tenant_id, author=self.request.user.pk
        )
        return (
            qs.select_for_update() if self.request.method in ("PATCH", "DELETE") else qs
        )

    def allowed(self):
        auth = alerting.access(
            self.request.tenant_id, self.request.user.pk, manage=True
        )
        if not auth:
            raise PermissionDenied()
        return auth[1]

    def get_serializer_class(self):
        return {
            "seed": Seed,
            "preview": Preview,
            "create": RuleCreate,
            "partial_update": RuleUpdate,
        }.get(self.action, RuleRead)

    def inputs(self, partial=False):
        s = self.get_serializer(data=self.request.data, partial=partial)
        s.is_valid(raise_exception=True)
        return dict(s.validated_data)

    def save_rule(self, instance=None):
        allowed = self.allowed()
        tenant = self.request.tenant_id
        data = self.inputs(partial=instance is not None)
        data.pop("slack_channels", None)
        data.pop("schema_version", None)
        if "condition" in data:
            data["condition"] = alerting.condition(data["condition"], allowed)
        if "recipient_emails" in data:
            data["recipients"] = alerting.targets(tenant, data.pop("recipient_emails"))
        if instance is None:
            instance = AlertRule.objects.create(
                tenant_id=tenant, author=self.request.user.pk, **data
            )
            status = 201
        else:
            for key, value in data.items():
                setattr(instance, key, value)
            instance.save()
            status = 200
        return Response(RuleRead(instance).data, status=status)

    @extend_schema(request=RuleCreate, responses={201: RuleRead})
    def create(self, request):
        return self.save_rule()

    @extend_schema(request=RuleUpdate, responses=RuleRead)
    def partial_update(self, request, pk=None):
        return self.save_rule(self.get_object())

    @extend_schema(request=Seed, responses=dict)
    @action(methods=["post"], detail=False)
    def seed(self, request):
        value = alerting.seed(self.inputs()["filter_bag"], self.allowed())
        return result(
            resource("alert-rule-seedings", {"condition": value, "schema_version": 1})
        )

    @extend_schema(request=Preview, responses=dict)
    @action(methods=["post"], detail=False)
    def preview(self, request):
        value = alerting.preview(
            request.tenant_id, self.allowed(), self.inputs()["condition"]
        )
        return result(resource("alert-rule-previews", value))


class AlertRecipientViewSet(BaseRLSViewSet):
    required_permissions = [Permissions.MANAGE_ALERTS]
    serializer_class = RuleRead
    filterset_class = RuleFilter
    http_method_names = ["get"]
    queryset = AlertRule.objects.none()

    def get_queryset(self):
        return AlertRule.objects.none()

    @extend_schema(responses=dict)
    def list(self, request):
        if not alerting.access(request.tenant_id, request.user.pk, manage=True):
            raise PermissionDenied()
        return result(
            [
                {
                    "type": "alert-recipients",
                    "id": str(m.user_id),
                    "attributes": {"email": m.user.email, "status": "confirmed"},
                }
                for m in alerting.members(request.tenant_id).order_by("user__email")
            ]
        )


class NoticeRead(RLSSerializer):
    event = serializers.CharField(source="evaluation.event", read_only=True)

    class Meta:
        model = AlertNotice
        fields = (
            "id",
            "event",
            "title",
            "summary",
            "email_status",
            "read_at",
            "inserted_at",
        )
        read_only_fields = fields


class NoticeFilter(FilterSet):
    unread = BooleanFilter(field_name="read_at", lookup_expr="isnull")

    class Meta:
        model = AlertNotice
        fields = []


class AlertInboxViewSet(BaseRLSViewSet):
    serializer_class = NoticeRead
    filterset_class = NoticeFilter
    ordering_fields = ["inserted_at"]
    ordering = ["-inserted_at", "id"]
    http_method_names = ["get", "post"]

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            return AlertNotice.objects.none()
        return alerting.visible_notices(
            self.request.tenant_id, self.request.user
        ).select_related("evaluation")

    def create(self, request):
        from rest_framework.exceptions import MethodNotAllowed

        raise MethodNotAllowed("POST")

    @extend_schema(request=None, responses=NoticeRead)
    @action(detail=True, methods=["post"])
    def read(self, request, pk=None):
        notice = self.get_object()
        if notice.read_at is None:
            notice.read_at = timezone.now()
            notice.save(update_fields=["read_at", "updated_at"])
        return Response(self.get_serializer(notice).data)
