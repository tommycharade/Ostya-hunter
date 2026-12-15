"""Inspect one registered Realtime gap with the bound read-only AWS scan role."""

import json
from uuid import UUID

from api.realtime import rescan
from botocore.exceptions import ClientError
from django.core.management.base import BaseCommand, CommandError


class Command(BaseCommand):
    help = "Rescan a Realtime region. Without --resolve, inspect without changing coverage."

    def add_arguments(self, parser):
        parser.add_argument("--tenant", type=UUID, required=True)
        parser.add_argument("--binding", type=UUID, required=True)
        parser.add_argument("--region", required=True)
        parser.add_argument("--resolve", action="store_true")

    def handle(self, *args, **options):
        try:
            result = rescan.run(
                options["tenant"],
                options["binding"],
                options["region"],
                resolve=options["resolve"],
            )
        except ClientError as exc:
            raise CommandError(
                f"Incomplete AWS inspection ({exc.operation_name}). No gap cleared."
            ) from None
        except Exception as exc:
            raise CommandError(
                f"Incomplete regional evidence ({type(exc).__name__}). No gap cleared."
            ) from None
        safe = [
            {k: r[k] for k in ("check", "version", "targets", "failures", "outcome")}
            for r in result["observations"]
        ]
        self.stdout.write(
            json.dumps(
                {
                    "region": result["region"],
                    "interval": result["interval"],
                    "controls": safe,
                    "resolved": result["resolved"],
                    "digest": result.get("summary", {}).get("digest"),
                },
                sort_keys=True,
            )
        )
