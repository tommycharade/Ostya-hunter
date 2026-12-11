from uuid import uuid4

from api.rls import RowLevelSecurityConstraint
from django.db import migrations, models
from django.db.models.deletion import CASCADE


class Migration(migrations.Migration):
    dependencies = [("api", "0101_architecture_snapshot")]

    operations = [
        migrations.CreateModel(
            name="ArchitectureViewJob",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("inserted_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("selection_digest", models.CharField(max_length=64)),
                ("selection", models.JSONField()),
                (
                    "state",
                    models.CharField(
                        choices=[
                            ("queued", "Queued"),
                            ("running", "Running"),
                            ("ready", "Ready"),
                            ("failed", "Failed"),
                            ("cancelled", "Cancelled"),
                        ],
                        default="queued",
                        max_length=12,
                    ),
                ),
                ("result", models.JSONField(null=True)),
                ("failure_code", models.CharField(blank=True, max_length=32)),
                (
                    "snapshot",
                    models.ForeignKey(
                        on_delete=CASCADE,
                        related_name="view_jobs",
                        to="api.architecturesnapshot",
                    ),
                ),
                ("tenant", models.ForeignKey(on_delete=CASCADE, to="api.tenant")),
            ],
            options={"db_table": "architecture_view_jobs"},
        ),
        migrations.AddConstraint(
            model_name="architectureviewjob",
            constraint=RowLevelSecurityConstraint(
                "tenant_id", name="rls_architecture_view_jobs"
            ),
        ),
        migrations.AddConstraint(
            model_name="architectureviewjob",
            constraint=models.UniqueConstraint(
                fields=["tenant", "snapshot", "selection_digest"],
                condition=models.Q(state__in=["queued", "running"]),
                name="architecture_view_active_selection",
            ),
        ),
        migrations.AddIndex(
            model_name="architectureviewjob",
            index=models.Index(
                fields=["tenant", "snapshot", "selection_digest", "-inserted_at"],
                name="architecture_view_selection",
            ),
        ),
    ]
