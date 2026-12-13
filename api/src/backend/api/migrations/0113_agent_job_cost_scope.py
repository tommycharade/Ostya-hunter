import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0112_cost_connections")]

    operations = [
        migrations.AlterField(
            model_name="agentjob",
            name="revision",
            field=models.ForeignKey(
                null=True,
                on_delete=django.db.models.deletion.CASCADE,
                to="api.architecturedesignrevision",
            ),
        ),
        migrations.AddField(
            model_name="agentjob",
            name="cost_connection",
            field=models.ForeignKey(
                null=True,
                on_delete=django.db.models.deletion.CASCADE,
                to="api.costconnection",
            ),
        ),
    ]
