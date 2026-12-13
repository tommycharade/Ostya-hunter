from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0120_alert_beat")]

    operations = [
        migrations.AddField(
            model_name="alertrule",
            name="policy_changed_at",
            field=models.DateTimeField(editable=False, null=True),
        ),
    ]
