"""Join the existing migration histories without rerunning either schema change."""

from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0117_agent_isolation"),
        ("api", "0117_merge_discovery_cost"),
    ]
    operations = []
