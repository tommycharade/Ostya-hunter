"""Trusted operator provisioning, deliberately absent from customer-facing routes."""

import json
from pathlib import Path
from uuid import UUID

from architecture_evidence.repository_access import register, revoke
from django.core.management.base import BaseCommand, CommandError
from django.db import IntegrityError


class Command(BaseCommand):
    help = (
        "Register or revoke an independently approved GitHub installation and finding."
    )

    def add_arguments(self, parser):
        parser.add_argument("--tenant", type=UUID, required=True)
        choice = parser.add_mutually_exclusive_group(required=True)
        choice.add_argument("--approved-manifest", type=Path)
        choice.add_argument("--revoke", type=UUID)

    def handle(self, *args, **options):
        tenant = options["tenant"]
        try:
            if options["revoke"]:
                revoke(tenant, options["revoke"])
                return "Revoked"
            path = options["approved_manifest"]
            if path.stat().st_size > 16384:
                raise ValueError
            return str(register(tenant, json.loads(path.read_bytes())))
        except (IntegrityError, OSError, ValueError, KeyError, TypeError):
            raise CommandError(
                "Could not verify this tenant, finding and source grant."
            ) from None
