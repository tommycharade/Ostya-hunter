import uuid

import api.rls
import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0129_merge_alerts_discovery_workloads")]
    operations = [
        migrations.CreateModel(
            name="DiscoveryDetector",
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
                ("family", models.UUIDField(default=uuid.uuid4)),
                ("revision", models.PositiveIntegerField()),
                ("actor", models.UUIDField()),
                ("name", models.CharField(max_length=64)),
                ("classification", models.CharField(max_length=48)),
                ("enabled", models.BooleanField()),
                ("sealed", models.BinaryField()),
                (
                    "tenant",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE, to="api.tenant"
                    ),
                ),
            ],
        ),
        migrations.AddConstraint(
            model_name="discoverydetector",
            constraint=api.rls.RowLevelSecurityConstraint(
                "tenant_id",
                name="rls_discovery_detector",
                statements=["SELECT", "INSERT", "DELETE"],
            ),
        ),
        migrations.AddConstraint(
            model_name="discoverydetector",
            constraint=models.UniqueConstraint(
                fields=("tenant", "family", "revision"),
                name="discovery_detector_revision",
            ),
        ),
    ]
