from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0123_operations_alertrule")]
    operations = [
        migrations.AddField(
            model_name="alertevaluation",
            name="snapshot",
            field=models.JSONField(null=True, editable=False),
        ),
        migrations.AddField(
            model_name="alertevaluation",
            name="coverage",
            field=models.JSONField(null=True, editable=False),
        ),
        migrations.AddField(
            model_name="alertevaluation",
            name="recovered_by",
            field=models.UUIDField(null=True, editable=False),
        ),
    ]
