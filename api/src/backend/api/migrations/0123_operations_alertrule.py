from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0122_alert_notice_delivery_finding_ids")]
    operations = [
        migrations.AddField(
            model_name="alertrule",
            name="team_id",
            field=models.UUIDField(null=True, editable=False),
        ),
        migrations.AddField(
            model_name="alertrule",
            name="backup_id",
            field=models.UUIDField(null=True, editable=False),
        ),
        migrations.AddField(
            model_name="alertrule",
            name="provider_scope",
            field=models.JSONField(null=True, editable=False),
        ),
        migrations.AddField(
            model_name="alertrule",
            name="revisions",
            field=models.JSONField(null=True, editable=False),
        ),
        migrations.AddField(
            model_name="alertrule",
            name="archived_at",
            field=models.DateTimeField(null=True, editable=False),
        ),
        migrations.AddField(
            model_name="alertrule",
            name="processing",
            field=models.JSONField(null=True, editable=False),
        ),
    ]
