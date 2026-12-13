"""Join deployed workloads and Data Discovery without rerunning schema changes."""

from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0112_deployed_workloads"),
        ("api", "0123_discovery_schedule"),
    ]
    operations = []
