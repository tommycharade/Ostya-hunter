from uuid import uuid4

from api.rls import RowLevelSecurityConstraint
from django.db import migrations, models
from django.db.models.deletion import CASCADE


class Migration(migrations.Migration):
    dependencies = [("api", "0100_attack_paths_tmp_db_reap_periodic_task")]

    operations = [
        migrations.CreateModel(
            name="ArchitectureSnapshot",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("inserted_at", models.DateTimeField(auto_now_add=True)),
                ("digest", models.CharField(max_length=64)),
                ("payload", models.JSONField()),
                (
                    "scan",
                    models.ForeignKey(
                        on_delete=CASCADE,
                        related_name="architecture_snapshots",
                        to="api.scan",
                    ),
                ),
                ("tenant", models.ForeignKey(on_delete=CASCADE, to="api.tenant")),
            ],
            options={"db_table": "architecture_snapshots"},
        ),
        migrations.AddConstraint(
            model_name="architecturesnapshot",
            constraint=RowLevelSecurityConstraint(
                "tenant_id",
                name="rls_architecture_snapshots",
                statements=["SELECT", "INSERT", "DELETE"],
            ),
        ),
        migrations.AddConstraint(
            model_name="architecturesnapshot",
            constraint=models.UniqueConstraint(
                fields=["tenant", "scan", "digest"],
                name="architecture_snapshot_version",
            ),
        ),
    ]
