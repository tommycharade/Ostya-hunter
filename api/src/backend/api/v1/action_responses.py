"""Named JSON:API response contracts for actions that return explicit resource objects."""

from rest_framework import serializers


class ActionResource(serializers.Serializer):
    """A JSON:API resource returned by an action, never a write serializer."""


class AgentEntry(ActionResource):
    agent_key = serializers.CharField()
    mode = serializers.CharField()
    available = serializers.BooleanField()
    can_start = serializers.BooleanField()

    class Meta:
        resource_name = "agents"


class AgentPolicyRead(ActionResource):
    roles = serializers.ListField(child=serializers.DictField())
    monthly_ceiling = serializers.IntegerField()
    monthly_used = serializers.IntegerField()
    rules = serializers.DictField()
    lifecycle = serializers.CharField()
    used = serializers.DictField(child=serializers.IntegerField())

    class Meta:
        resource_name = "agent-policies"


class AgentEventRead(ActionResource):
    actor_id = serializers.UUIDField(allow_null=True)
    agent_key = serializers.CharField()
    job_id = serializers.UUIDField(allow_null=True)
    event = serializers.CharField()
    units = serializers.IntegerField()
    at = serializers.DateTimeField()

    class Meta:
        resource_name = "agent-events"


class CostSetupRead(ActionResource):
    state = serializers.ChoiceField(choices=["off", "managed", "pending", "enabled"])
    setup = serializers.CharField(required=False)
    error = serializers.CharField(required=False)
    template = serializers.DictField(required=False)

    class Meta:
        resource_name = "cost-onboarding"


class CostConnectionRead(ActionResource):
    account = serializers.CharField()
    label = serializers.CharField()

    class Meta:
        resource_name = "cost-connections"


class RemediationInputRead(ActionResource):
    design_id = serializers.UUIDField()
    revision_id = serializers.UUIDField()
    review_id = serializers.UUIDField()
    can_start = serializers.BooleanField()
    design_name = serializers.CharField()
    revision_number = serializers.IntegerField()
    check_id = serializers.CharField()
    resource_arn = serializers.CharField()
    repository = serializers.CharField()
    template_path = serializers.CharField()
    base_commit = serializers.CharField()

    class Meta:
        resource_name = "remediation-inputs"


class AlertHealthRead(ActionResource):
    state = serializers.CharField()
    name = serializers.CharField()
    version = serializers.DateTimeField()
    effective_since = serializers.DateTimeField()
    last_evaluation = serializers.DateTimeField(allow_null=True)
    last_outcome = serializers.CharField(allow_null=True)
    checked_at = serializers.DateTimeField(allow_null=True)
    last_success = serializers.DateTimeField(allow_null=True)
    next_digest = serializers.DateTimeField(allow_null=True)
    missing_count = serializers.IntegerField()
    missing = serializers.ListField(child=serializers.DictField())
    revisions = serializers.ListField(child=serializers.DictField())
    team_id = serializers.UUIDField(allow_null=True)
    backup_id = serializers.UUIDField(allow_null=True)
    provider_scope = serializers.ListField(child=serializers.UUIDField())
    can_assign = serializers.BooleanField()
    teams = serializers.ListField(child=serializers.DictField())
    backups = serializers.ListField(child=serializers.DictField())
    providers = serializers.ListField(child=serializers.DictField())

    class Meta:
        resource_name = "alert-health"


class AlertBackfillRead(ActionResource):
    created = serializers.IntegerField()
    recovered = serializers.IntegerField()

    class Meta:
        resource_name = "alert-backfills"


class AlertSeedRead(ActionResource):
    condition = serializers.DictField()
    schema_version = serializers.IntegerField()
    omissions = serializers.ListField()

    class Meta:
        resource_name = "alert-rule-seedings"


class AlertPreviewRead(ActionResource):
    summary = serializers.DictField()
    matched = serializers.BooleanField()
    evaluation_failed = serializers.BooleanField()
    coverage = serializers.DictField()

    class Meta:
        resource_name = "alert-rule-previews"


class AlertRecipientRead(ActionResource):
    email = serializers.EmailField()
    status = serializers.ChoiceField(choices=["confirmed", "pending"])

    class Meta:
        resource_name = "alert-recipients"


class AlertMatchesRead(ActionResource):
    availability = serializers.ChoiceField(
        choices=["available", "incomplete", "legacy"]
    )
    snapshot = serializers.DictField()
    title = serializers.CharField()
    archived = serializers.BooleanField()
    event = serializers.CharField()
    matched_at = serializers.DateTimeField()
    summary = serializers.DictField()
    page = serializers.IntegerField()
    pages = serializers.IntegerField()
    matches = serializers.ListField(child=serializers.DictField())

    class Meta:
        resource_name = "alert-matches"


class MonitorTimelineRead(ActionResource):
    state = serializers.ChoiceField(choices=["available", "expired", "legacy"])
    issues = serializers.ListField(child=serializers.DictField())

    class Meta:
        resource_name = "monitor-timelines"


class DiscoveryAccessRead(ActionResource):
    rights = serializers.ListField(child=serializers.CharField())
    roles = serializers.ListField(child=serializers.DictField(), required=False)
    rules = serializers.DictField(required=False)
    frozen = serializers.BooleanField(required=False)

    class Meta:
        resource_name = "discovery-access"


class DiscoveryDetectorRead(ActionResource):
    family = serializers.UUIDField()
    revision = serializers.IntegerField()
    name = serializers.CharField()
    classification = serializers.CharField()
    enabled = serializers.BooleanField()
    at = serializers.DateTimeField()
    definition = serializers.DictField(required=False)

    class Meta:
        resource_name = "discovery-detectors"


class DiscoveryDetectorDraftRead(ActionResource):
    definition = serializers.DictField()
    samples = serializers.ListField(child=serializers.CharField())

    class Meta:
        resource_name = "discovery-detector-drafts"


class DiscoveryDetectorTestRead(ActionResource):
    counts = serializers.ListField(child=serializers.IntegerField(min_value=0))
    spans = serializers.ListField(
        child=serializers.ListField(
            child=serializers.ListField(
                child=serializers.IntegerField(min_value=0),
                min_length=2,
                max_length=2,
            )
        )
    )

    class Meta:
        resource_name = "discovery-detector-tests"


class DiscoveryCandidateRead(ActionResource):
    name = serializers.CharField()
    kind = serializers.CharField()
    account = serializers.CharField()
    region = serializers.CharField()
    registered = serializers.BooleanField()
    reason = serializers.CharField(allow_blank=True)
    observed = serializers.DateTimeField(allow_null=True)

    class Meta:
        resource_name = "discovery-candidates"


class DiscoveryApprovalRead(ActionResource):
    digest = serializers.CharField()
    template = serializers.CharField()

    class Meta:
        resource_name = "discovery-setup"


class DiscoveryPreparationRead(DiscoveryApprovalRead):
    ticket = serializers.CharField()
    expires = serializers.DateTimeField()
    name = serializers.CharField()
    account = serializers.CharField()
    region = serializers.CharField()
    processing = serializers.CharField()
    retention = serializers.IntegerField()
    hold = serializers.BooleanField()
    revision = serializers.IntegerField()


class DiscoveryHandoffRead(DiscoveryApprovalRead):
    source = serializers.UUIDField()
    runtime = serializers.UUIDField()
    ticket = serializers.CharField()
    expires = serializers.DateTimeField()
    account = serializers.CharField()
    region = serializers.CharField()
    stack = serializers.CharField()


class DiscoveryStateRead(ActionResource):
    source = serializers.UUIDField()
    state = serializers.CharField()

    class Meta:
        resource_name = "discovery-setup"


class DiscoveryCompletionRead(DiscoveryStateRead):
    runtime = serializers.UUIDField()
