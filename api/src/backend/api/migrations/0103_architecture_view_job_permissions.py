from api.rls import RowLevelSecurityConstraint
from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [("api", "0102_architecture_view_jobs")]

    operations = [
        migrations.RemoveConstraint(
            model_name="architectureviewjob", name="rls_architecture_view_jobs"
        ),
        migrations.AddConstraint(
            model_name="architectureviewjob",
            constraint=RowLevelSecurityConstraint(
                "tenant_id",
                name="rls_architecture_view_jobs",
                statements=["SELECT", "INSERT", "UPDATE", "DELETE"],
            ),
        ),
    ]
