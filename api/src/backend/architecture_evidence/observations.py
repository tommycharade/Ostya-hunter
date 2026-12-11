"""Queue optional runtime reads with the same connection and snapshot access rules."""

from datetime import timedelta

from api.db_utils import rls_transaction
from api.models import (
    ArchitectureObservation,
    ArchitectureSnapshot,
    ArchitectureViewJob,
    Scan,
)
from api.utils import initialize_prowler_provider
from architecture_evidence.authorization import may_manage_scan
from architecture_evidence.aws_observations import (
    collect_observations,
    has_trace_anchor,
)
from architecture_evidence.contract import EvidenceContractError, content_digest
from architecture_evidence.generation import freeze_evidence_selection
from billiard.exceptions import SoftTimeLimitExceeded
from celery import shared_task
from config.celery import RLSTask
from django.db import transaction
from django.utils import timezone
from prowler.providers.aws.aws_provider import AwsProvider

_STATE = ArchitectureViewJob.State


def start_observation(
    tenant_id, scan_id, author_id, snapshot_id, resource_ids, region, minutes
):
    with rls_transaction(tenant_id):
        scan = (
            Scan.objects.select_for_update(of=("self",))
            .filter(
                tenant_id=tenant_id,
                pk=scan_id,
                provider__connected=True,
            )
            .first()
        )
        snapshot = ArchitectureSnapshot.objects.filter(
            tenant_id=tenant_id,
            scan_id=scan_id,
            pk=snapshot_id,
            scan__provider__connected=True,
        ).first()
        if (
            scan is None
            or snapshot is None
            or snapshot.payload["source"]["cloud"] != "aws"
        ):
            raise EvidenceContractError("Choose an AWS snapshot from this connection.")
        selection = freeze_evidence_selection(snapshot, resource_ids, [])
        if (
            minutes not in (15, 30, 60)
            or region not in snapshot.payload["source"]["regions"]
            or region == "global"
        ):
            raise EvidenceContractError(
                "Choose a saved workload region and sample window."
            )
        if not any(
            node["id"] in resource_ids and node["region"] == region
            for node in snapshot.payload["resources"]
        ):
            raise EvidenceContractError(
                "Choose a region used by the selected workload."
            )
        end = timezone.now().replace(second=0, microsecond=0)
        rows = snapshot.observations.filter(tenant_id=tenant_id)
        active = rows.filter(state__in=[_STATE.QUEUED, _STATE.RUNNING]).first()
        start = end - timedelta(minutes=minutes)
        if active and active.inserted_at < timezone.now() - timedelta(minutes=3):
            _finish(tenant_id, active.pk, "unavailable")
            active = None
        if active:
            if (
                active.selection == selection
                and active.region == region
                and active.window_start == start
            ):
                return active
            raise EvidenceContractError(
                "A sample is already collecting for this snapshot."
            )
        previous = rows.filter(
            region=region,
            selection=selection,
            window_start=start,
            window_end=end,
            state=_STATE.READY,
        ).first()
        if previous:
            return previous
        observation = ArchitectureObservation.objects.create(
            tenant_id=tenant_id,
            snapshot=snapshot,
            author_id=author_id,
            selection=selection,
            region=region,
            window_start=start,
            window_end=end,
        )
        transaction.on_commit(lambda: _dispatch(str(tenant_id), str(observation.pk)))
        return observation


def _dispatch(tenant_id, identity):
    try:
        collect_architecture_observation.delay(
            tenant_id=tenant_id, observation_id=identity
        )
    except Exception:
        _finish(tenant_id, identity, "unavailable")


def _finish(tenant_id, identity, failure=None, *, result=None):
    with rls_transaction(tenant_id):
        rows = ArchitectureObservation.objects.filter(tenant_id=tenant_id, pk=identity)
        if result and rows.filter(
            state=_STATE.RUNNING, snapshot__scan__provider__connected=True
        ).update(
            state=_STATE.READY,
            result=result,
            updated_at=timezone.now(),
        ):
            return
        rows.filter(state__in=[_STATE.QUEUED, _STATE.RUNNING]).update(
            state=_STATE.FAILED,
            result={"status": failure or "unavailable"},
            updated_at=timezone.now(),
        )


@shared_task(
    base=RLSTask,
    name="architecture-collect-observation",
    queue="celery",
    acks_late=False,
    soft_time_limit=65,
    time_limit=78,
)
def collect_architecture_observation(tenant_id, observation_id):
    try:
        with rls_transaction(tenant_id):
            rows = ArchitectureObservation.objects.filter(
                tenant_id=tenant_id, pk=observation_id
            )
            if not rows.filter(state=_STATE.QUEUED).update(
                state=_STATE.RUNNING, updated_at=timezone.now()
            ):
                return
            observation = rows.select_related("snapshot__scan__provider").get()
            snapshot = observation.snapshot
            provider = snapshot.scan.provider
            source = snapshot.payload["source"]
            if (
                not may_manage_scan(tenant_id, observation.author_id, provider)
                or source["cloud"] != "aws"
                or source["accountId"] != provider.uid
                or source["connectionId"] != str(provider.pk)
                or content_digest(snapshot.payload) != snapshot.digest
            ):
                _finish(tenant_id, observation_id, "unavailable")
                return
            sample = (
                snapshot.payload,
                observation.selection["resourceIds"],
                observation.region,
                observation.window_start,
                observation.window_end,
            )
            if not has_trace_anchor(*sample[:3]):
                _finish(
                    tenant_id,
                    observation_id,
                    result=collect_observations(None, *sample),
                )
                return
            scan_provider = initialize_prowler_provider(provider)
        if (
            not isinstance(scan_provider, AwsProvider)
            or scan_provider.identity.account != provider.uid
            or observation.region not in scan_provider.generate_regional_clients("ec2")
        ):
            _finish(tenant_id, observation_id, "unavailable")
            return
        report = collect_observations(
            scan_provider.session.current_session,
            *sample,
        )
        with rls_transaction(tenant_id):
            if not may_manage_scan(tenant_id, observation.author_id, provider):
                _finish(tenant_id, observation_id, "unavailable")
                return
            _finish(tenant_id, observation_id, result=report)
    except SoftTimeLimitExceeded:
        _finish(tenant_id, observation_id, "timeout")
    except Exception:
        # Provider errors may contain identifiers or upstream response data.
        _finish(tenant_id, observation_id, "unavailable")
