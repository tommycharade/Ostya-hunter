"""Shared issue identity, append-only evidence and operator mute history."""

from django.db import models

from .alert_models import AlertRecord
from .realtime_models import isolated


class MonitorIssue(AlertRecord):
    connection = models.ForeignKey("RealtimeConnection", on_delete=models.CASCADE)
    identity = models.CharField(max_length=64)
    region = models.CharField(max_length=40)
    target = models.TextField()
    control = models.CharField(max_length=128)
    version = models.CharField(max_length=80)
    last_observed = models.DateTimeField(null=True)
    opened = models.BooleanField(default=False)
    occurrence = models.PositiveIntegerField(default=0)
    recheck = models.BooleanField(default=False)
    acknowledged_at = models.DateTimeField(null=True)
    assigned_to = models.UUIDField(null=True)

    class Meta:
        constraints = [
            isolated("monitor_issue"),
            models.UniqueConstraint(
                fields=["tenant", "connection", "identity"], name="monitor_identity"
            ),
        ]

    class JSONAPIMeta:
        resource_name = "monitor-issues"


class MonitorObservation(AlertRecord):
    issue = models.ForeignKey(
        MonitorIssue, on_delete=models.CASCADE, related_name="observations"
    )
    reference = models.UUIDField()
    source = models.CharField(max_length=12)
    observed = models.DateTimeField()
    status = models.CharField(max_length=24)
    occurrence = models.PositiveIntegerField()
    decision = models.CharField(max_length=36)
    policy = models.CharField(max_length=64)
    details = models.JSONField(default=dict)
    routed_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            isolated("monitor_observation"),
            models.UniqueConstraint(
                fields=["tenant", "issue", "reference", "source"],
                name="monitor_input_once",
            ),
        ]
        indexes = [
            models.Index(
                fields=["tenant", "routed_at", "inserted_at"], name="monitor_handoff"
            )
        ]

    class JSONAPIMeta:
        resource_name = "monitor-observations"


class MonitorMute(AlertRecord):
    issue = models.ForeignKey(
        MonitorIssue, on_delete=models.CASCADE, related_name="mutes"
    )
    actor = models.UUIDField()
    reason = models.CharField(max_length=500)
    expires_at = models.DateTimeField()
    cleared_at = models.DateTimeField(null=True)
    cleared_by = models.UUIDField(null=True)

    class Meta:
        constraints = [isolated("monitor_mute")]

    class JSONAPIMeta:
        resource_name = "monitor-mutes"
