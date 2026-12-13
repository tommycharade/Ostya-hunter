import uuid

import api.rls
import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0119_discovery_authority"),
    ]

    operations = [
        migrations.CreateModel(
            name="DiscoveryGrant",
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
                ("actor", models.UUIDField(null=True)),
                ("revision", models.PositiveIntegerField()),
                ("fingerprint", models.CharField(max_length=64)),
                ("digest", models.CharField(max_length=64)),
                ("sealed", models.BinaryField()),
                ("state", models.CharField(max_length=16)),
                (
                    "source",
                    models.OneToOneField(
                        on_delete=django.db.models.deletion.CASCADE,
                        related_name="grant",
                        to="api.discoverysource",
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
            model_name="discoverygrant",
            constraint=api.rls.RowLevelSecurityConstraint(
                "tenant_id",
                name="rls_discovery_grant",
                statements=["SELECT", "INSERT", "DELETE", "UPDATE"],
            ),
        ),
        migrations.AddConstraint(
            model_name="discoverygrant",
            constraint=models.UniqueConstraint(
                fields=("tenant", "fingerprint", "revision"),
                name="discovery_grant_revision",
            ),
        ),
        migrations.AddConstraint(
            model_name="discoverygrant",
            constraint=models.UniqueConstraint(
                condition=models.Q(("state__in", ["approved", "revoking"])),
                fields=("tenant", "fingerprint"),
                name="discovery_grant_current",
            ),
        ),
        migrations.AddConstraint(
            model_name="discoverygrant",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    ("state__in", ["approved", "revoking", "revoked", "historical"])
                ),
                name="discovery_grant_state",
            ),
        ),
    ]
