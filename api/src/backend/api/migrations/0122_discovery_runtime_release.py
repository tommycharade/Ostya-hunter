from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0121_discovery_runtime")]
    operations = [
        migrations.AddField(
            model_name="discoveryruntime",
            name="release",
            field=models.BinaryField(null=True),
        ),
        migrations.AddField(
            model_name="discoverysource",
            name="controller_seen",
            field=models.DateTimeField(null=True),
        ),
    ]
