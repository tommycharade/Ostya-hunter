"""Per-organisation alert rules, immutable evaluation keys and recipient outbox."""

from uuid import uuid4

from api.rls import RowLevelSecurityConstraint, RowLevelSecurityProtectedModel
from django.contrib.postgres.fields import ArrayField
from django.db import models


class AlertRecord(RowLevelSecurityProtectedModel):
    id = models.UUIDField(primary_key=True, default=uuid4, editable=False)
    inserted_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


def isolation(name):
    return RowLevelSecurityConstraint(
        "tenant_id",
        name=f"rls_{name}",
        statements=["SELECT", "INSERT", "UPDATE", "DELETE"],
    )


class AlertRule(AlertRecord):
    source = models.CharField(
        max_length=12,
        choices=[("scan", "Scan"), ("realtime", "Realtime"), ("either", "Either")],
        default="scan",
    )
    author = models.UUIDField()
    name = models.CharField(max_length=120)
    description = models.TextField(blank=True)
    enabled = models.BooleanField(default=True)
    trigger = models.CharField(
        max_length=16,
        choices=[("after_scan", "After scan"), ("daily", "Daily"), ("both", "Both")],
    )
    condition = models.JSONField()
    recipients = models.JSONField(default=dict)
    team_id = models.UUIDField(null=True, editable=False)
    backup_id = models.UUIDField(null=True, editable=False)
    provider_scope = models.JSONField(null=True, editable=False)
    revisions = models.JSONField(null=True, editable=False)
    archived_at = models.DateTimeField(null=True, editable=False)
    processing = models.JSONField(null=True, editable=False)
    policy_changed_at = models.DateTimeField(null=True, editable=False)

    @property
    def effective_since(self):
        # Before the first edit, including on legacy rules, the edit time is the baseline.
        return self.policy_changed_at or self.updated_at

    class Meta:
        constraints = [isolation("alert_rule")]

    class JSONAPIMeta:
        resource_name = "alert-rules"


class AlertEvaluation(AlertRecord):
    rule = models.ForeignKey(
        AlertRule, on_delete=models.CASCADE, related_name="evaluations"
    )
    snapshot = models.JSONField(null=True, editable=False)
    coverage = models.JSONField(null=True, editable=False)
    recovered_by = models.UUIDField(null=True, editable=False)
    event = models.CharField(max_length=60)

    class Meta:
        constraints = [
            isolation("alert_evaluation"),
            models.UniqueConstraint(
                fields=["tenant", "rule", "event"], name="unique_alert_event"
            ),
        ]

    class JSONAPIMeta:
        resource_name = "alert-evaluations"


class AlertNotice(AlertRecord):
    evaluation = models.ForeignKey(AlertEvaluation, on_delete=models.CASCADE)
    recipient = models.UUIDField()
    title = models.CharField(max_length=120)
    summary = models.JSONField()
    providers = models.JSONField()
    inbox_finding_ids = ArrayField(models.UUIDField(), null=True, editable=False)
    delivery_finding_ids = ArrayField(models.UUIDField(), null=True, editable=False)
    read_at = models.DateTimeField(null=True)
    email_status = models.CharField(max_length=20, default="in_app_only")
    attempts = models.PositiveSmallIntegerField(default=0)
    retry_at = models.DateTimeField(null=True)
    message_id = models.CharField(max_length=180, blank=True)

    class Meta:
        constraints = [
            isolation("alert_notice"),
            models.UniqueConstraint(
                fields=["tenant", "recipient", "evaluation"], name="unique_alert_notice"
            ),
        ]
        indexes = [
            models.Index(
                fields=["tenant", "recipient", "-inserted_at"],
                name="alert_inbox_by_user",
            ),
            models.Index(
                fields=["tenant", "email_status", "retry_at"], name="alert_outbox_due"
            ),
        ]

    class JSONAPIMeta:
        resource_name = "alert-notices"
