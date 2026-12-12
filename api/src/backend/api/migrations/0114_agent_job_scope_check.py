from django.contrib.postgres.operations import AddConstraintNotValid
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("api", "0113_agent_job_cost_scope")]

    operations = [
        AddConstraintNotValid(
            model_name="agentjob",
            constraint=models.CheckConstraint(
                condition=(
                    models.Q(
                        agent_key="cloud_cost_analyst",
                        revision__isnull=True,
                        cost_connection__isnull=False,
                    )
                    | (
                        ~models.Q(agent_key="cloud_cost_analyst")
                        & models.Q(revision__isnull=False, cost_connection__isnull=True)
                    )
                ),
                name="agent_job_scope_matches_agent",
            ),
        ),
    ]
