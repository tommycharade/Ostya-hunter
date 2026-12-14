"""Collect once, or poll on a dedicated worker using an operator-owned manifest."""

import json
import time
from pathlib import Path

from api.realtime.collector import collect
from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections


class Command(BaseCommand):
    help = "Poll verified AWS feeds and repair missing management activity. No remediation."

    def add_arguments(self, parser):
        parser.add_argument("--bindings", type=Path, required=True)
        parser.add_argument("--watch", action="store_true")

    def handle(self, *args, **options):
        path = options["bindings"]
        while True:
            if path.is_symlink() or path.stat().st_mode & 0o077:
                raise CommandError("Private binding file required")
            rows = json.loads(path.read_text())
            if not isinstance(rows, list) or not rows:
                raise CommandError("Expected at least one binding")
            for key in ("binding", "provider", "external_id"):
                if len({row[key] for row in rows}) != len(rows):
                    raise CommandError("Repeated connection configuration")
            unavailable = 0
            for row in rows:
                try:
                    if not collect(row):
                        unavailable += 1
                except Exception:
                    unavailable += 1
                finally:
                    close_old_connections()
            self.stdout.write(
                f"Checked {len(rows)} connections. Transport incomplete for {unavailable}. See Realtime for coverage."
            )
            if not options["watch"]:
                if unavailable:
                    raise CommandError("Incomplete regional collection")
                return
            time.sleep(30)
