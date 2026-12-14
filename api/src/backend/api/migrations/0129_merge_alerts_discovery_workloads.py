"""Join Alerts and Realtime with Data Discovery and deployed workloads."""

from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0124_merge_discovery_workloads"),
        ("api", "0128_monitor_journey"),
    ]
    operations = []
