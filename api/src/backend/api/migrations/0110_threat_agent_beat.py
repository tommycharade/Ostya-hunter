from django.db import migrations

TASK = "reconcile-threat-agent-jobs"


def register(apps, schema_editor):
    schedules = apps.get_model("django_celery_beat", "IntervalSchedule")
    tasks = apps.get_model("django_celery_beat", "PeriodicTask")
    interval, _ = schedules.objects.get_or_create(every=10, period="seconds")
    tasks.objects.update_or_create(
        name=TASK,
        defaults={"task": TASK, "interval": interval, "queue": "celery"},
    )


def unregister(apps, schema_editor):
    apps.get_model("django_celery_beat", "PeriodicTask").objects.filter(
        name=TASK
    ).delete()


class Migration(migrations.Migration):
    dependencies = [
        ("api", "0109_agent_jobs"),
        ("django_celery_beat", "0019_alter_periodictasks_options"),
    ]
    operations = [migrations.RunPython(register, unregister)]
