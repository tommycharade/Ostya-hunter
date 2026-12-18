"""Data Discovery tables. Observations and their policy context are append-only."""

from uuid import uuid4

from api.rls import RowLevelSecurityConstraint, RowLevelSecurityProtectedModel
from django.db import models


def security(name, immutable=False):
    return RowLevelSecurityConstraint(
        "tenant_id",
        name=f"rls_discovery_{name}",
        statements=["SELECT", "INSERT", "DELETE"]
        if immutable
        else ["SELECT", "INSERT", "UPDATE", "DELETE"],
    )


class Record(RowLevelSecurityProtectedModel):
    id = models.UUIDField(primary_key=True, default=uuid4, editable=False)
    inserted_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class DiscoverySource(Record):
    resource = models.ForeignKey("Resource", on_delete=models.CASCADE)
    binding = models.UUIDField()
    scope = models.JSONField()
    actor = models.UUIDField(null=True)
    validated = models.BooleanField(default=False)
    enabled = models.BooleanField(default=True)
    schedule = models.UUIDField(null=True)
    paused_policy = models.UUIDField(null=True)
    controller_seen = models.DateTimeField(null=True)
    grant_pending = models.BooleanField(default=False)

    class Meta:
        constraints = [
            security("source"),
            models.UniqueConstraint(
                fields=["tenant", "binding"], name="discovery_binding"
            ),
        ]

    class JSONAPIMeta:
        resource_name = "discovery-sources"


class DiscoveryPolicy(Record):
    source = models.ForeignKey(
        DiscoverySource, related_name="policies", on_delete=models.CASCADE
    )
    revision = models.PositiveIntegerField()
    actor = models.UUIDField()
    settings = models.JSONField()

    class Meta:
        constraints = [
            security("policy", True),
            models.UniqueConstraint(
                fields=["tenant", "source", "revision"], name="discovery_revision"
            ),
        ]

    class JSONAPIMeta:
        resource_name = "discovery-policies"


ACTIVE = ("REQUESTED", "PLANNING", "RUNNING", "FINALISING", "CANCEL_REQUESTED")


class DiscoveryRun(Record):
    source = models.ForeignKey(
        DiscoverySource, related_name="runs", on_delete=models.CASCADE
    )
    policy = models.ForeignKey(DiscoveryPolicy, null=True, on_delete=models.CASCADE)
    actor = models.UUIDField()
    key = models.CharField(max_length=160)
    intent = models.CharField(max_length=16)
    target = models.UUIDField(null=True)
    state = models.CharField(max_length=24, default="REQUESTED")
    coverage = models.CharField(max_length=16, default="UNKNOWN")
    context = models.JSONField(default=dict)
    summary = models.JSONField(default=dict)
    finished = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            security("run"),
            models.UniqueConstraint(
                fields=["tenant", "source", "key"], name="discovery_request"
            ),
            models.UniqueConstraint(
                fields=["tenant", "source"],
                condition=models.Q(state__in=ACTIVE),
                name="discovery_one_active",
            ),
        ]

    class JSONAPIMeta:
        resource_name = "discovery-runs"


class DiscoveryAttempt(Record):
    run = models.ForeignKey(
        DiscoveryRun, related_name="attempts", on_delete=models.CASCADE
    )
    execution = models.TextField()
    runtime = models.JSONField(default=dict)
    task = models.TextField(blank=True)
    deadline = models.DateTimeField()
    state = models.CharField(max_length=24, default="CLAIMED")
    manifest = models.JSONField(null=True)

    class Meta:
        constraints = [
            security("attempt"),
            models.UniqueConstraint(
                fields=["tenant", "execution"], name="discovery_execution"
            ),
        ]

    class JSONAPIMeta:
        resource_name = "discovery-attempts"


class DiscoveryUnit(Record):
    attempt = models.ForeignKey(DiscoveryAttempt, on_delete=models.CASCADE)
    locator = models.CharField(max_length=64)
    result = models.JSONField()

    class Meta:
        constraints = [
            security("unit", True),
            models.UniqueConstraint(
                fields=["tenant", "attempt", "locator"], name="discovery_unit_once"
            ),
        ]

    class JSONAPIMeta:
        resource_name = "discovery-units"


class DiscoveryFinding(Record):
    policy = models.ForeignKey(
        DiscoveryPolicy, related_name="issues", on_delete=models.CASCADE
    )
    entity = models.CharField(max_length=40)
    last_run = models.ForeignKey(DiscoveryRun, on_delete=models.CASCADE)
    last_seen = models.DateTimeField()
    status = models.CharField(max_length=48, default="OPEN")
    owner = models.CharField(max_length=160, blank=True)
    expires = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            security("finding"),
            models.UniqueConstraint(
                fields=["tenant", "policy", "entity"], name="discovery_group"
            ),
        ]

    class JSONAPIMeta:
        resource_name = "discovery-findings"


class DiscoveryEvent(Record):
    source = models.ForeignKey(DiscoverySource, on_delete=models.CASCADE)
    actor = models.UUIDField()
    occurrence = models.DateTimeField(null=True)
    action = models.CharField(max_length=48)
    run = models.ForeignKey(DiscoveryRun, null=True, on_delete=models.CASCADE)
    issue = models.ForeignKey(
        DiscoveryFinding, null=True, on_delete=models.CASCADE, related_name="events"
    )
    detail = models.JSONField(default=dict)

    class Meta:
        constraints = [
            security("event", True),
            models.UniqueConstraint(
                fields=("tenant", "source", "occurrence"),
                condition=models.Q(occurrence__isnull=False),
                name="discovery_occurrence",
            ),
        ]

    class JSONAPIMeta:
        resource_name = "discovery-events"


class DiscoveryGrant(Record):
    """One decision for one scope version. Only the lifecycle state may advance."""

    source = models.OneToOneField(
        DiscoverySource, related_name="grant", on_delete=models.CASCADE
    )
    actor = models.UUIDField(null=True)
    revision = models.PositiveIntegerField()
    fingerprint = models.CharField(max_length=64)
    digest = models.CharField(max_length=64)
    sealed = models.BinaryField()
    state = models.CharField(max_length=16)

    class Meta:
        constraints = [
            security("grant"),
            models.UniqueConstraint(
                fields=["tenant", "fingerprint", "revision"],
                name="discovery_grant_revision",
            ),
            models.UniqueConstraint(
                fields=["tenant", "fingerprint"],
                condition=models.Q(state__in=["approved", "revoking"]),
                name="discovery_grant_current",
            ),
            models.CheckConstraint(
                condition=models.Q(
                    state__in=["approved", "revoking", "revoked", "historical"]
                ),
                name="discovery_grant_state",
            ),
        ]

    class JSONAPIMeta:
        resource_name = "discovery-grants"


class DiscoveryRuntime(Record):
    """Append-only platform outputs. Never store worker keys or STS credentials."""

    grant = models.ForeignKey(
        DiscoveryGrant, related_name="runtimes", on_delete=models.CASCADE
    )
    revision = models.PositiveIntegerField()
    machine = models.TextField()
    cluster = models.TextField()
    schedule = models.TextField()
    definition = models.TextField()
    digest = models.CharField(max_length=71)
    release = models.BinaryField(null=True)
    secret_arn = models.TextField()
    secret_version = models.CharField(max_length=64)
    expires = models.DateTimeField()

    class Meta:
        constraints = [
            security("runtime", True),
            models.UniqueConstraint(
                fields=["tenant", "grant", "revision"],
                name="discovery_runtime_revision",
            ),
            models.UniqueConstraint(
                fields=["tenant", "secret_arn", "secret_version"],
                name="discovery_runtime_secret",
            ),
        ]

    class JSONAPIMeta:
        resource_name = "discovery-runtimes"


class DiscoveryDetector(Record):
    """Each publication creates an immutable, independently addressable revision."""

    family = models.UUIDField(default=uuid4)
    revision = models.PositiveIntegerField()
    actor = models.UUIDField()
    name = models.CharField(max_length=64)
    classification = models.CharField(max_length=48)
    enabled = models.BooleanField()
    sealed = models.BinaryField()

    class Meta:
        constraints = [
            security("detector", True),
            models.UniqueConstraint(
                fields=["tenant", "family", "revision"],
                name="discovery_detector_revision",
            ),
        ]

    class JSONAPIMeta:
        resource_name = "discovery-detectors"
