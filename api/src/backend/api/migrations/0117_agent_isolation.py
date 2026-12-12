import uuid

import api.rls
import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0116_cost_agent_beat"),
    ]

    operations = [
        migrations.CreateModel(
            name="AgentEvent",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4,
                        editable=False,
                        primary_key=True,
                        serialize=False,
                    ),
                ),
                ("inserted_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("actor_id", models.UUIDField(null=True)),
                ("job_id", models.UUIDField(null=True)),
                ("agent_key", models.CharField(max_length=48)),
                ("event", models.CharField(max_length=32)),
                ("units", models.PositiveIntegerField(default=0)),
                (
                    "tenant",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.DO_NOTHING,
                        db_constraint=False,
                        to="api.tenant",
                    ),
                ),
            ],
            options={
                "db_table": "agent_events",
                "abstract": False,
                "constraints": [],
            },
        ),
        migrations.CreateModel(
            name="AgentPolicy",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4,
                        editable=False,
                        primary_key=True,
                        serialize=False,
                    ),
                ),
                ("inserted_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("rules", models.JSONField(default=dict)),
                ("lifecycle", models.CharField(default="active", max_length=16)),
                ("frozen_at", models.DateTimeField(null=True)),
                (
                    "tenant",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE, to="api.tenant"
                    ),
                ),
            ],
            options={
                "db_table": "agent_policies",
                "abstract": False,
                "constraints": [
                    models.UniqueConstraint(
                        fields=("tenant",), name="one_agent_policy_per_tenant"
                    )
                ],
            },
        ),
        migrations.CreateModel(
            name="AgentSource",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4,
                        editable=False,
                        primary_key=True,
                        serialize=False,
                    ),
                ),
                ("inserted_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("finding_id", models.UUIDField()),
                ("installation_id", models.PositiveBigIntegerField()),
                ("repository_id", models.PositiveBigIntegerField()),
                ("binding", models.JSONField()),
                ("read_roles", models.JSONField()),
                ("enabled", models.BooleanField(default=True)),
                (
                    "provider",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE, to="api.provider"
                    ),
                ),
                (
                    "tenant",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE, to="api.tenant"
                    ),
                ),
            ],
            options={
                "db_table": "agent_sources",
                "abstract": False,
                "constraints": [
                    models.UniqueConstraint(
                        fields=("tenant", "finding_id"),
                        name="one_agent_source_per_finding",
                    )
                ],
            },
        ),
        migrations.RunSQL(
            "ALTER TABLE agent_events ADD CONSTRAINT agent_event_organisation "
            "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE",
            "ALTER TABLE agent_events DROP CONSTRAINT agent_event_organisation",
        ),
        migrations.AddConstraint(
            model_name="agentevent",
            constraint=api.rls.RowLevelSecurityConstraint(
                "tenant_id", name="rls_agent_events", statements=["SELECT", "INSERT"]
            ),
        ),
        migrations.AddConstraint(
            model_name="agentpolicy",
            constraint=api.rls.RowLevelSecurityConstraint(
                "tenant_id",
                name="rls_agent_policies",
                statements=["SELECT", "INSERT", "UPDATE", "DELETE"],
            ),
        ),
        migrations.AddConstraint(
            model_name="agentsource",
            constraint=api.rls.RowLevelSecurityConstraint(
                "tenant_id",
                name="rls_agent_sources",
                statements=["SELECT", "INSERT", "UPDATE", "DELETE"],
            ),
        ),
    ]
