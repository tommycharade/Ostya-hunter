"""Backfill retained evidence, one small transaction at a time."""

from uuid import UUID

from api.db_utils import rls_transaction
from api.models import ArchitectureSnapshot
from architecture_evidence.workload_index import index_snapshot
from django.core.management.base import BaseCommand


class Command(BaseCommand):
    help = (
        "Index retained AWS snapshots for one tenant. Re-running skips indexed scans."
    )

    def add_arguments(self, parser):
        parser.add_argument("--tenant", required=True, type=UUID)

    def handle(self, tenant, **_options):
        count = 0
        while True:
            with rls_transaction(str(tenant)):
                batch = list(
                    ArchitectureSnapshot.objects.filter(
                        tenant_id=tenant,
                        scan__provider__provider="aws",
                        workloadindex__isnull=True,
                    )
                    .select_related("scan")
                    .order_by("pk")[:20]
                )
                if not batch:
                    break
                for snapshot in batch:
                    index_snapshot(snapshot)
                count += len(batch)
        self.stdout.write(f"Indexed {count} retained AWS snapshots.")
