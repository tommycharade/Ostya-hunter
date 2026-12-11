from django_celery_beat.schedulers import DatabaseScheduler


class OstyaDatabaseScheduler(DatabaseScheduler):
    def schedule_changed(self):
        # django-celery-beat records the first marker without refreshing its cache.
        had_marker = self._last_timestamp is not None
        return super().schedule_changed() or (
            not had_marker and self._last_timestamp is not None
        )
