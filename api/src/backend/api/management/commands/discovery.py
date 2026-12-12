import time

import boto3
from api.db_utils import rls_transaction
from botocore.config import Config
from data_discovery.bindings import bindings, register
from data_discovery.controller import reconcile
from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections


class Command(BaseCommand):
    help = "Register approved inventory sources or drive one reconciliation cycle."

    def add_arguments(self, parser):
        parser.add_argument("action", choices=["register", "reconcile"])
        parser.add_argument(
            "--watch", action="store_true", help="Reconcile every fifteen seconds."
        )

    def handle(self, action, watch=False, **_kwargs):
        if watch and action != "reconcile":
            raise CommandError("Only reconciliation can be watched")
        while True:
            close_old_connections()
            failures = self.cycle(action)
            if not watch:
                if failures:
                    raise CommandError(f"{failures} bindings require attention")
                return
            time.sleep(15)

    def cycle(self, action):
        failures = 0
        for uid, b in bindings().items():
            try:
                if action == "register":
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
