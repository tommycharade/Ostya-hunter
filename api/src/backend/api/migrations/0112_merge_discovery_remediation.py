"""Join the existing migration histories without rerunning either schema change."""

from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0111_data_discovery"),
        ("api", "0111_remediation_agent_jobs"),
    ]
    operations = []
