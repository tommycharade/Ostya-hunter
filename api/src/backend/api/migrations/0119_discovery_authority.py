"""Default-deny Discovery grants and retain non-secret stop references."""

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0118_merge_discovery_isolation")]
    operations = [
        migrations.AddField(
            model_name="agentpolicy",
            name="discovery",
            field=models.JSONField(default=dict),
        ),
        migrations.AddField(
            model_name="discoveryattempt",
            name="runtime",
            field=models.JSONField(default=dict),
        ),
        # Existing bindings predate revocation tracking. Require explicit
        # offboarding confirmation even if their file has gone away.
        migrations.AddField(
            model_name="discoverysource",
            name="grant_pending",
            field=models.BooleanField(default=True),
            preserve_default=False,
        ),
        migrations.AlterField(
            model_name="discoverysource",
            name="grant_pending",
            field=models.BooleanField(default=False),
        ),
    ]
