import uuid

import api.rls
import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0120_discovery_grant"),
    ]

    operations = [
        migrations.CreateModel(
            name="DiscoveryRuntime",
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
                ("revision", models.PositiveIntegerField()),
                ("machine", models.TextField()),
                ("cluster", models.TextField()),
                ("schedule", models.TextField()),
                ("definition", models.TextField()),
                ("digest", models.CharField(max_length=71)),
                ("secret_arn", models.TextField()),
                ("secret_version", models.CharField(max_length=64)),
                ("expires", models.DateTimeField()),
                (
                    "grant",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="runtimes",
                        to="api.discoverygrant",
                    ),
                ),
                (
                    "tenant",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.CASCADE, to="api.tenant"
                    ),
                ),
            ],
        ),
        migrations.AddConstraint(
            model_name="discoveryruntime",
            constraint=api.rls.RowLevelSecurityConstraint(
                "tenant_id",
                name="rls_discovery_runtime",
                statements=["SELECT", "INSERT", "DELETE"],
            ),
        ),
        migrations.AddConstraint(
            model_name="discoveryruntime",
            constraint=models.UniqueConstraint(
                fields=("tenant", "grant", "revision"),
                name="discovery_runtime_revision",
            ),
        ),
        migrations.AddConstraint(
            model_name="discoveryruntime",
            constraint=models.UniqueConstraint(
                fields=("tenant", "secret_arn", "secret_version"),
                name="discovery_runtime_secret",
            ),
        ),
    ]
