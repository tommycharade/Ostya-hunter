import time

from api.alert_delivery import tick
from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections


class Command(BaseCommand):
    help = "Reconcile completed scans, UTC digests and alert deliveries."

    def add_arguments(self, parser):
        parser.add_argument("--watch", action="store_true")

    def handle(self, *args, **options):
        while True:
            close_old_connections()
            count, failed = tick()
            if count or failed or not options["watch"]:
                self.stdout.write(
                    f"Created {count} notifications, {failed} failed workspaces."
                )
            if not options["watch"]:
                if failed:
                    raise CommandError("Alert processing failed.")
                return
            time.sleep(60)
