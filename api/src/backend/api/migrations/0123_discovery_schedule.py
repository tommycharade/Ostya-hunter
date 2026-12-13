from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0122_discovery_runtime_release")]
    operations = [
        migrations.AddField(
            model_name="discoverysource",
            name="paused_policy",
            field=models.UUIDField(null=True),
        ),
        migrations.AddField(
            model_name="discoveryevent",
            name="occurrence",
            field=models.DateTimeField(null=True),
        ),
        migrations.AddConstraint(
            model_name="discoveryevent",
            constraint=models.UniqueConstraint(
                fields=("tenant", "source", "occurrence"),
                condition=models.Q(occurrence__isnull=False),
                name="discovery_occurrence",
            ),
        ),
    ]
