import json
import sys
import time
from uuid import UUID

import boto3
from api.db_utils import rls_transaction
from api.models import DiscoverySource
from botocore.config import Config
from data_discovery.bindings import bindings, register
from data_discovery.controller import reconcile
from data_discovery.lifecycle import retired_binding
from data_discovery.operations import retention, status
from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections


class Command(BaseCommand):
    help = "Register, reconcile, monitor or expire discovery evidence."

    def add_arguments(self, parser):
        parser.add_argument(
            "action",
            choices=[
                "register",
                "plan-runtime",
                "verify-runtime",
                "reconcile",
                "status",
                "retention",
                "drain",
                "retire",
                "archive",
                "confirm-revoked",
            ],
        )
        parser.add_argument(
            "--tenant",
            type=UUID,
            help="Tenant for managed reconciliation or offboarding.",
        )
        parser.add_argument("--binding", help="Select one approved binding UUID.")
        parser.add_argument(
            "--apply",
            action="store_true",
            help="Apply retention or explicitly confirm an offboarding operation.",
        )
        parser.add_argument(
            "--watch", action="store_true", help="Reconcile every fifteen seconds."
        )

    def handle(
        self, action, watch=False, binding=None, apply=False, tenant=None, **_kwargs
    ):
        if action in ("drain", "retire", "confirm-revoked", "archive"):
            if not tenant or not binding or not apply or watch:
                raise CommandError(
                    "Offboarding requires --tenant, --binding and --apply."
                )
            try:
                uid = str(UUID(binding))
                with rls_transaction(str(tenant)):
                    if action == "archive":
                        from data_discovery.registry import archive

                        archive(tenant, uid)
                        return
                    b = retired_binding(tenant, uid, action)
                if b:
                    self.reconcile_binding(uid, b)
                return
            except (ValueError, DiscoverySource.DoesNotExist):
                raise CommandError("Unknown tenant or binding.") from None
        if tenant or action in ("plan-runtime", "verify-runtime"):
            from data_discovery import managed

            if (
                not tenant
                or not binding
                or action not in ("plan-runtime", "verify-runtime", "reconcile")
                or (watch and action != "reconcile")
                or apply != (action == "verify-runtime")
            ):
                raise CommandError(
                    "Specify --tenant and --binding. Only verify-runtime requires --apply."
                )
            try:
                uid = str(UUID(binding))
                if action != "reconcile":
                    request = json.loads(sys.stdin.read(65536))
                    if action == "plan-runtime":
                        with rls_transaction(str(tenant)):
                            doc = managed.plan(
                                tenant, uid, request["parameters"], request["expires"]
                            )
                        self.stdout.write(json.dumps(doc, sort_keys=True))
                    else:
                        runtime = managed.register(tenant, uid, request)
                        self.stdout.write(str(runtime.pk))
                    return
                while True:
                    try:
                        managed.cycle(tenant, uid)
                    except managed.FAILURES:
                        if not watch:
                            raise
                        self.stderr.write(
                            "Managed runtime unavailable. Check controller health and pending stops."
                        )
                    if not watch:
                        return
                    close_old_connections()
                    time.sleep(15)
            except managed.FAILURES:
                raise CommandError("Managed runtime unavailable.") from None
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
                elif b.get("kind") != "supabase":
                    self.reconcile_binding(uid, b)
            except Exception as e:
                self.stderr.write(f"{uid} {type(e).__name__}")
                failures += 1
        return failures

    def reconcile_binding(self, uid, b):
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
