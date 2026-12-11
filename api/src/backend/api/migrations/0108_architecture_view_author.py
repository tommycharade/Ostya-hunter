from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0107_architecture_observations")]

    operations = [
        migrations.AddField(
            model_name="architectureviewjob",
            name="author_id",
            field=models.UUIDField(null=True),
        ),
    ]
