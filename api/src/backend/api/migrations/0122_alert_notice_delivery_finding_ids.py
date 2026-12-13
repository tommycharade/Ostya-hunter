from django.contrib.postgres.fields import ArrayField
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0121_alert_rule_policy_changed_at")]

    operations = [
        migrations.AddField(
            model_name="alertnotice",
            name="delivery_finding_ids",
            field=ArrayField(models.UUIDField(), editable=False, null=True),
        ),
    ]
