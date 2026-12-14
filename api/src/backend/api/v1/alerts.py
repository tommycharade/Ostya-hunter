"""Ostya alert rule management and per-member inbox."""

from uuid import uuid4

from api import alert_operations, alert_ownership, alerting
from api.base_views import BaseRLSViewSet
from api.models import AlertNotice, AlertRule
from api.rbac.permissions import Permissions
from api.realtime import dispatch, timeline
from api.v1 import action_responses as output
from api.v1.serializers import BaseSerializerV1, RLSSerializer
from django.db.models import Q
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
            "source",
            "enabled",
            "condition",
            "recipient_emails",
            "team_id",
            "backup_id",
            "provider_scope",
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
    source = serializers.ChoiceField(choices=dispatch.SOURCES, required=False)
    condition = serializers.DictField()

    class JSONAPIMeta:
        resource_name = "alert-rule-previews"


class Backfill(Input):
    start = serializers.DateTimeField()
    end = serializers.DateTimeField()
    version = serializers.CharField(max_length=60)

    class JSONAPIMeta:
        resource_name = "alert-backfills"


class RuleCreate(Input):
    source = serializers.ChoiceField(choices=dispatch.SOURCES, required=False)
    acknowledge_omissions = serializers.BooleanField(required=False)
    team_id = serializers.UUIDField(required=False)
    backup_id = serializers.UUIDField(required=False)
    provider_scope = serializers.ListField(
        child=serializers.UUIDField(), allow_empty=False, max_length=100, required=False
    )
    version = serializers.CharField(max_length=60, required=False)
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
        allowed = self.allowed()
        tenant = self.request.tenant_id
        actor = self.request.user.pk
        private = Q(team_id__isnull=True, author=actor)
        shared = Q(team_id__isnull=False, provider_scope__contained_by=list(allowed))
        if not alert_ownership.org_admin(tenant, actor):
            shared &= Q(backup_id=actor) | Q(
                team_id__in=list(
                    self.request.user.roles.using(alerting.MainRouter.admin_db)
                    .filter(tenant_id=tenant)
                    .values_list("pk", flat=True)
                )
            )
        qs = AlertRule.objects.filter(
            private | shared, tenant_id=tenant, archived_at__isnull=True
        )
        return (
            qs.select_for_update()
            if self.request.method in ("PATCH", "DELETE") or self.action == "backfill"
            else qs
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
            "backfill": Backfill,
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
        actor = self.request.user.pk
        omissions = alerting.reviewed_condition(data, allowed, tenant, actor)
        alert_ownership.assignment(tenant, actor, allowed, instance, data)
        dispatch.validate(
            tenant,
            data.get("source", instance.source if instance else "scan"),
            allowed,
            data.get("condition") or (instance.condition if instance else {}),
        )
        if "recipient_emails" in data:
            data["recipients"] = alerting.targets(tenant, data.pop("recipient_emails"))
        if instance is None:
            instance = AlertRule.objects.create(
                tenant_id=tenant, author=self.request.user.pk, **data
            )
            status = 201
        else:
            if not instance.revisions:
                alert_ownership.remember(instance, instance.author, "previous")
            alerting.update_rule(instance, data)
            status = 200
        alert_ownership.remember(
            instance,
            actor,
            "create" if status == 201 else "transfer" if "team_id" in data else "edit",
            omissions,
        )
        return Response(RuleRead(instance).data, status=status)

    def destroy(self, request, pk=None):
        rule = self.get_object()
        if rule.team_id:
            alert_ownership.require_version(rule, request.headers.get("If-Match"))
        alert_ownership.archive(rule, request.user.pk)
        return Response(status=204)

    @extend_schema(responses={200: output.AlertHealthRead()})
    @action(methods=["get"], detail=True)
    def health(self, request, pk=None):
        return result(
            resource(
                "alert-health",
                alert_operations.health(
                    self.get_object(), request.user.pk, self.allowed()
                ),
            )
        )

    @extend_schema(request=Backfill, responses={200: output.AlertBackfillRead()})
    @action(methods=["post"], detail=True)
    def backfill(self, request, pk=None):
        return result(
            resource(
                "alert-backfills",
                alert_operations.backfill(
                    self.get_object(), request.user.pk, self.inputs()
                ),
            )
        )

    @extend_schema(request=RuleCreate, responses={201: RuleRead()})
    def create(self, request):
        return self.save_rule()

    @extend_schema(request=RuleUpdate, responses=RuleRead())
    def partial_update(self, request, pk=None):
        return self.save_rule(self.get_object())

    @extend_schema(request=Seed, responses={200: output.AlertSeedRead()})
    @action(methods=["post"], detail=False)
    def seed(self, request):
        data = alerting.seed(
            self.inputs()["filter_bag"],
            self.allowed(),
            request.tenant_id,
            request.user.pk,
        )
        return result(resource("alert-rule-seedings", data))

    @extend_schema(request=Preview, responses={200: output.AlertPreviewRead()})
    @action(methods=["post"], detail=False)
    def preview(self, request):
        data = self.inputs()
        source = data.get("source", "scan")
        args = (request.tenant_id, self.allowed(), data["condition"])
        value = (
            alerting.preview(*args)
            if source == "scan"
            else dispatch.preview(*args, source)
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

    @extend_schema(filters=False, responses={200: output.AlertRecipientRead(many=True)})
    def list(self, request):
        if not alerting.access(request.tenant_id, request.user.pk, manage=True):
            raise PermissionDenied()
        return result(
            [
                {
                    "type": "alert-recipients",
                    "id": str(m.user_id),
                    "attributes": {
                        "email": m.user.email,
                        "status": "confirmed" if m.email_verified else "pending",
                    },
                }
                for m in alerting.recipient_directory(request.tenant_id)
            ]
        )


class IssueAction(Input):
    issue = serializers.UUIDField()
    operation = serializers.ChoiceField(
        choices=["mute", "unmute", "acknowledge", "assign_to_me"]
    )
    reason = serializers.CharField(required=False, max_length=500)
    expires_at = serializers.DateTimeField(required=False)

    class JSONAPIMeta:
        resource_name = "monitor-actions"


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

    @extend_schema(exclude=True)
    def create(self, request):
        from rest_framework.exceptions import MethodNotAllowed

        raise MethodNotAllowed("POST")

    @extend_schema(responses={200: output.AlertMatchesRead()})
    @action(methods=["get"], detail=True)
    def matches(self, request, pk=None):
        notice = self.get_object()
        return result(
            resource(
                "alert-matches",
                alert_operations.evidence(
                    notice, request.query_params.get("page[number]", 1)
                ),
            )
        )

    @extend_schema(request=None, responses=NoticeRead())
    @action(detail=True, methods=["post"])
    def read(self, request, pk=None):
        notice = self.get_object()
        if notice.read_at is None:
            notice.read_at = timezone.now()
            notice.save(update_fields=["read_at", "updated_at"])
        return Response(self.get_serializer(notice).data)

    @extend_schema(responses={200: output.MonitorTimelineRead()})
    @action(methods=["get"], detail=True)
    def timeline(self, request, pk=None):
        return result(
            resource(
                "monitor-timelines", timeline.view(self.get_object(), request.user.pk)
            )
        )

    def get_serializer_class(self):
        return IssueAction if self.action == "operate" else NoticeRead

    @extend_schema(request=IssueAction, responses={200: output.MonitorTimelineRead()})
    @action(methods=["post"], detail=True)
    def operate(self, request, pk=None):
        notice = self.get_object()
        payload = self.get_serializer(data=request.data)
        payload.is_valid(raise_exception=True)
        timeline.operate(notice, request.user.pk, payload.validated_data)
        return result(
            resource("monitor-timelines", timeline.view(notice, request.user.pk))
        )
