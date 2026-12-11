import json
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
from api.exceptions import ConflictException
from api.models import Scan
from config.celery import celery_app
from django_celery_beat.models import IntervalSchedule, PeriodicTask
from kombu.utils.imports import symbol_by_name
from tasks.beat import schedule_provider_scan


@pytest.mark.django_db
class TestScheduleProviderScan:
    def test_schedule_provider_scan_success(self, aws_provider):
        provider_instance = aws_provider

        with patch(
            "tasks.tasks.perform_scheduled_scan_task.apply_async"
        ) as mock_apply_async:
            assert Scan.all_objects.count() == 0
            result = schedule_provider_scan(provider_instance)

            assert result is not None
            assert Scan.all_objects.count() == 1

            mock_apply_async.assert_called_once_with(
                kwargs={
                    "tenant_id": str(provider_instance.tenant_id),
                    "provider_id": str(provider_instance.id),
                },
                countdown=5,
            )

            task_name = f"scan-perform-scheduled-{provider_instance.id}"
            periodic_task = PeriodicTask.objects.get(name=task_name)
            assert periodic_task is not None
            assert periodic_task.interval.every == 24
            assert periodic_task.interval.period == IntervalSchedule.HOURS
            assert periodic_task.task == "scan-perform-scheduled"
            assert json.loads(periodic_task.kwargs) == {
                "tenant_id": str(provider_instance.tenant_id),
                "provider_id": str(provider_instance.id),
            }

    def test_schedule_provider_scan_already_exists(self, aws_provider):
        provider_instance = aws_provider

        # First, schedule the scan
        with patch("tasks.tasks.perform_scheduled_scan_task.apply_async"):
            schedule_provider_scan(provider_instance)

        # Now, try scheduling again, should raise ConflictException
        with pytest.raises(ConflictException) as exc_info:
            schedule_provider_scan(provider_instance)

        assert "There is already a scheduled scan for this provider." in str(
            exc_info.value
        )

    def test_remove_periodic_task(self, aws_provider):
        provider_instance = aws_provider

        assert Scan.objects.count() == 0
        with patch("tasks.tasks.perform_scheduled_scan_task.apply_async"):
            schedule_provider_scan(provider_instance)

        assert Scan.objects.count() == 1
        scan = Scan.objects.first()
        periodic_task = scan.scheduler_task
        assert periodic_task is not None

        periodic_task.delete()

        scan.refresh_from_db()
        # Assert the scan still exists but its scheduler_task is set to None
        # Otherwise, Scan.DoesNotExist would be raised
        assert Scan.objects.get(id=scan.id).scheduler_task is None


def test_beat_reloads_when_the_first_schedule_marker_appears(monkeypatch):
    scheduler_class = symbol_by_name(celery_app.conf.beat_scheduler)
    scheduler = scheduler_class(app=celery_app, lazy=True)
    first_change = datetime(2026, 12, 11, tzinfo=UTC)
    next_change = first_change + timedelta(seconds=1)
    timestamps = iter((None, first_change, first_change, next_change))

    monkeypatch.setattr(scheduler.Changes, "last_change", lambda: next(timestamps))
    monkeypatch.setattr(
        "django_celery_beat.schedulers.close_old_connections", lambda: None
    )
    monkeypatch.setattr(
        "django_celery_beat.schedulers.transaction.commit", lambda: None
    )

    assert scheduler.schedule_changed() is False
    assert scheduler.schedule_changed() is True
    assert scheduler.schedule_changed() is False
    assert scheduler.schedule_changed() is True
