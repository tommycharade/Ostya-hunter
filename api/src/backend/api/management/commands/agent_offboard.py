from uuid import UUID

from architecture_evidence.agent_lifecycle import (
    PendingCleanup,
    deletion_ready,
    freeze,
    purge,
)
from botocore.exceptions import BotoCoreError, ClientError
from django.core.management.base import BaseCommand, CommandError


class Command(BaseCommand):
    help = "Check, freeze or permanently purge agent data for one customer."

    def add_arguments(self, parser):
        parser.add_argument("--tenant", type=UUID, required=True)
        parser.add_argument(
            "--action", choices=["status", "freeze", "purge"], default="status"
        )
        parser.add_argument("--confirm-tenant", type=UUID)

    def handle(self, *args, **options):
        tenant = options["tenant"]
        action = options["action"]
        if action != "status":
            if options["confirm_tenant"] != tenant:
                raise CommandError(
                    "The confirmation must match the selected organisation."
                )
            try:
                (freeze if action == "freeze" else purge)(tenant)
            except (KeyError, ValueError, PendingCleanup, BotoCoreError, ClientError):
                raise CommandError(
                    "Cleanup is incomplete. Verify worker termination, quiet period and archive permissions."
                ) from None
        return (
            "Ready for tenant deletion"
            if deletion_ready(tenant)
            else "Agent data remains"
        )
