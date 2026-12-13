"""Tenant-protected collection state. Raw CloudTrail payloads never enter storage."""

from uuid import uuid4

from api.rls import RowLevelSecurityConstraint, RowLevelSecurityProtectedModel
from django.db import models


class RealtimeSecurityConstraint(RowLevelSecurityConstraint):
    """Keep the write policy when Django clones constraints from abstract models."""

    def deconstruct(self):
        path, args, kwargs = super().deconstruct()
        return path, args, {**kwargs, "statements": list(self.statements)}


def isolated(name):
    return RealtimeSecurityConstraint(
        "tenant_id",
        name="rls_realtime_" + name,
        statements=["SELECT", "INSERT", "UPDATE", "DELETE"],
    )


class RealtimeBase(RowLevelSecurityProtectedModel):
    id = models.UUIDField(primary_key=True, default=uuid4, editable=False)
    inserted_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        abstract = True


class RealtimeConnection(RealtimeBase):
    provider = models.ForeignKey("Provider", on_delete=models.CASCADE)
    account = models.CharField(max_length=12)
    partition = models.CharField(max_length=16, default="aws")
    binding = models.UUIDField(unique=True)
    inventory = models.JSONField(default=dict)
    feeds = models.JSONField(default=dict)
    policy = models.JSONField(default=dict)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            isolated("connection"),
            models.UniqueConstraint(
                fields=["tenant", "provider"], name="realtime_provider"
            ),
        ]


class RealtimeReceipt(RealtimeBase):
    connection = models.ForeignKey(RealtimeConnection, on_delete=models.CASCADE)
    account = models.CharField(max_length=12)
    event = models.UUIDField()
    operation = models.CharField(max_length=80)
    region = models.CharField(max_length=32)
    epoch = models.CharField(max_length=64)
    occurred = models.BigIntegerField()
    targets = models.JSONField(default=list)
    decision = models.CharField(max_length=16)
    via_queue = models.BooleanField(default=False)
    outcome = models.JSONField(null=True)
    completed = models.BooleanField(default=False)

    class Meta:
        constraints = [
            isolated("receipt"),
            models.UniqueConstraint(
                fields=["tenant", "connection", "account", "event"],
                name="realtime_once",
            ),
        ]
        indexes = [
            models.Index(
                fields=["connection", "epoch", "occurred"], name="realtime_proof"
            )
        ]


class RealtimeAttempt(RealtimeBase):
    connection = models.ForeignKey(RealtimeConnection, on_delete=models.CASCADE)
    receipt = models.ForeignKey(RealtimeReceipt, null=True, on_delete=models.CASCADE)
    transport = models.CharField(max_length=12)
    region = models.CharField(max_length=32)
    status = models.CharField(max_length=24)
    diagnostic = models.CharField(max_length=32, blank=True)

    class Meta:
        constraints = [isolated("attempt")]


class RealtimeWindow(RealtimeBase):
    connection = models.ForeignKey(RealtimeConnection, on_delete=models.CASCADE)
    region = models.CharField(max_length=32)
    epoch = models.CharField(max_length=64)
    cursor = models.JSONField(default=dict)
    version = models.PositiveIntegerField(default=0)

    class Meta:
        constraints = [
            isolated("window"),
            models.UniqueConstraint(
                fields=["tenant", "connection", "region", "epoch"],
                name="realtime_cursor",
            ),
        ]
