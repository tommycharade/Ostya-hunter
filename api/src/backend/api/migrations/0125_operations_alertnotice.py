from django.contrib.postgres.fields import ArrayField
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0124_operations_alertevaluation")]
    operations = [
        migrations.AddField(
            model_name="alertnotice",
            name="inbox_finding_ids",
            field=ArrayField(models.UUIDField(), null=True, editable=False),
        ),
    ]
