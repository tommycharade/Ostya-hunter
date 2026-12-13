from django.contrib.postgres.operations import ValidateConstraint
from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [("api", "0114_agent_job_scope_check")]

    operations = [
        ValidateConstraint(model_name="agentjob", name="agent_job_scope_matches_agent"),
    ]
