"""Install tenant-scoped writes explicitly. The generated constraint defaults to SELECT."""

from api.rls import RowLevelSecurityConstraint
from django.db import migrations


class Migration(migrations.Migration):
    atomic = True
    dependencies = [("api", "0126_realtime_coverage")]
    operations = [
        operation
        for table in ("connection", "receipt", "attempt", "window")
        for operation in (
            migrations.RemoveConstraint(
                model_name=f"realtime{table}", name=f"rls_realtime_{table}"
            ),
            migrations.AddConstraint(
                model_name=f"realtime{table}",
                constraint=RowLevelSecurityConstraint(
                    "tenant_id",
                    statements=["SELECT", "INSERT", "UPDATE", "DELETE"],
                    name=f"rls_realtime_{table}",
                ),
            ),
        )
    ]
