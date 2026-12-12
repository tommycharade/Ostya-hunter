import json
import time

import boto3
from api.db_utils import rls_transaction
from api.models import DiscoverySource
from botocore.config import Config
from data_discovery.bindings import bindings, register
from data_discovery.controller import reconcile
from data_discovery.operations import retention, status
from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections


class Command(BaseCommand):
    help = "Register, reconcile, monitor or expire discovery evidence."

    def add_arguments(self, parser):
        parser.add_argument(
            "action", choices=["register", "reconcile", "status", "retention"]
        )
        parser.add_argument("--binding", help="Select one approved binding UUID.")
        parser.add_argument(
            "--apply",
            action="store_true",
            help="Apply one retention batch for the selected binding.",
        )
        parser.add_argument(
            "--watch", action="store_true", help="Reconcile every fifteen seconds."
        )

    def handle(self, action, watch=False, binding=None, apply=False, **_kwargs):
        if apply and (not binding or action != "retention"):
            raise CommandError("--apply requires retention and an explicit --binding")
        if watch and action != "reconcile":
            raise CommandError("Only reconciliation can be watched")
        while True:
            failures = self.cycle(action, binding, apply)
            if not watch:
                if failures:
                    raise CommandError(f"{failures} bindings require attention")
                return
            close_old_connections()
            time.sleep(15)

    def cycle(self, action, binding=None, apply=False):
        failures = 0
        configured = bindings()
        if binding and binding not in configured:
            raise CommandError("Unknown binding")
        for uid, b in configured.items():
            if binding and uid != binding:
                continue
            try:
                if action in ("status", "retention"):
                    with rls_transaction(b["tenant"]):
                        source = DiscoverySource.objects.get(
                            tenant_id=b["tenant"],
                            resource_id=b["resource"],
                            binding=uid,
                        )
                        metrics = (
                            status(source)
                            if action == "status"
                            else retention(source, apply=apply)
                        )
                    self.stdout.write(
                        json.dumps(
                            {"binding": uid, "action": action, **metrics},
                            sort_keys=True,
                        )
                    )
                elif action == "register":
                    with rls_transaction(b["tenant"]):
                        register(uid, b)
                else:
                    config = Config(
                        region_name=b["region"],
                        connect_timeout=4,
                        read_timeout=8,
                        retries={"total_max_attempts": 3},
                    )
                    reconcile(
                        uid,
                        b,
                        boto3.client("stepfunctions", config=config),
                        boto3.client("ecs", config=config),
                    )
            except Exception as e:
                self.stderr.write(f"{uid} {type(e).__name__}")
                failures += 1
        return failures
