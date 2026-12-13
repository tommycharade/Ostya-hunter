"""Tenant records behind deployed views. The scan and design models remain independent."""

from uuid import uuid4

from api.rls import RowLevelSecurityConstraint, RowLevelSecurityProtectedModel
from django.db import models


class WorkloadRecord(RowLevelSecurityProtectedModel):
    id = models.UUIDField(primary_key=True, default=uuid4, editable=False)
    inserted_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class WorkloadIndex(WorkloadRecord):
    """Inventory bindings and grouping evidence frozen with a particular scan."""

    snapshot = models.OneToOneField("ArchitectureSnapshot", on_delete=models.CASCADE)
    graph = models.JSONField()

    class Meta:
        constraints = [
            RowLevelSecurityConstraint(
                "tenant_id",
                name="rls_workload_index",
                statements=["SELECT", "INSERT", "DELETE"],
            )
        ]

    class JSONAPIMeta:
        resource_name = "workload-indexes"


class WorkloadChange(WorkloadRecord):
    """Immutable corrections refer to persistent keys, never layout positions."""

    author_id = models.UUIDField()
    command = models.JSONField()

    class Meta:
        constraints = [
            RowLevelSecurityConstraint(
                "tenant_id",
                name="rls_workload_change",
                statements=["SELECT", "INSERT", "DELETE"],
            )
        ]

    class JSONAPIMeta:
        resource_name = "workload-changes"


class WorkloadLayout(WorkloadRecord):
    author_id = models.UUIDField()
    environment = models.UUIDField()
    digest = models.CharField(max_length=64)
    state = models.CharField(max_length=12, default="queued")
    presentation = models.JSONField(default=dict)

    class Meta:
        constraints = [
            RowLevelSecurityConstraint(
                "tenant_id",
                name="rls_workload_layout",
                statements=["SELECT", "INSERT", "UPDATE", "DELETE"],
            ),
            models.UniqueConstraint(
                fields=["tenant", "environment", "digest"], name="workload_layout_once"
            ),
        ]

    class JSONAPIMeta:
        resource_name = "workload-layouts"
