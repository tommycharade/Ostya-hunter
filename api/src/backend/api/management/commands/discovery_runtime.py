"""Private, explicitly scoped operations. No approval signer lives in Hunter."""

import json
import sys
import time
from pathlib import Path
from uuid import UUID

from data_discovery import automation, managed
from django.core.exceptions import ObjectDoesNotExist
from django.core.management.base import BaseCommand, CommandError


def unique_fields(pairs):
    value = dict(pairs)
    managed.require(len(pairs) == len(value))
    return value


class Command(BaseCommand):
    help = "Preview or advance one independently approved managed Discovery operation."

    def add_arguments(self, parser):
        parser.add_argument(
            "operation", choices=["provision", "deprovision", "check-reader"]
        )
        parser.add_argument(
            "--watch",
            action="store_true",
            help="Poll one approved stack operation for up to 20 minutes.",
        )
        parser.add_argument("--tenant", required=True, type=UUID)
        parser.add_argument("--binding", required=True, type=UUID)
        parser.add_argument(
            "--template", type=Path, help="Reviewed runtime.json for provisioning only."
        )
        parser.add_argument(
            "--apply",
            action="store_true",
            help="Requires an independently signed operation on standard input.",
        )

    def handle(self, operation, tenant, binding, template, apply, watch, **options):
        try:
            managed.require((operation == "provision") == bool(template))
            managed.require(not watch or (apply and operation != "check-reader"))
            document = None
            if template:
                with template.open("rb") as stream:
                    raw = stream.read(51201)
                managed.require(len(raw) <= 51200)
                document = json.loads(raw, object_pairs_hook=unique_fields)
            payload = {}
            if template or apply:
                raw = sys.stdin.read(65537)
                managed.require(len(raw) <= 65536)
                payload = json.loads(raw, object_pairs_hook=unique_fields)
            deadline = time.monotonic() + 1200
            while True:
                result = automation.execute(
                    tenant, binding, operation, payload, template=document, apply=apply
                )
                if (
                    not watch
                    or result.get("state")
                    not in ("CREATING", "IDENTIFIED", "DELETING", "WAIT_STACK")
                    or time.monotonic() + 15 >= deadline
                ):
                    break
                time.sleep(15)
        except (*managed.FAILURES, ObjectDoesNotExist, RecursionError):
            raise CommandError(
                "Runtime operation blocked. Check the approval, account, stack and pending work."
            ) from None
        self.stdout.write(json.dumps(result, sort_keys=True))
