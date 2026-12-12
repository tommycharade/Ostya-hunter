import uuid

import api.rls
import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0111_remediation_agent_jobs")]

    operations = [
        migrations.CreateModel(
            name="CostConnection",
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
                ("account", models.CharField(max_length=12)),
                ("role_arn", models.CharField(max_length=512)),
                ("external_id", models.CharField(max_length=256)),
                ("billing_view_arn", models.CharField(blank=True, max_length=512)),
                ("enabled", models.BooleanField(default=False)),
                (
                    "provider",
                    models.OneToOneField(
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
            options={"db_table": "cost_connections"},
        ),
        migrations.AddConstraint(
            model_name="costconnection",
            constraint=api.rls.RowLevelSecurityConstraint(
                "tenant_id",
                name="rls_cost_connections",
                statements=["SELECT", "INSERT", "UPDATE", "DELETE"],
            ),
        ),
    ]
