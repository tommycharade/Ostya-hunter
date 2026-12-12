"""Join the existing migration histories without rerunning either schema change."""

from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0112_merge_discovery_remediation"),
        ("api", "0116_cost_agent_beat"),
    ]
    operations = []
