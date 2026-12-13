"""Dispatch account billing jobs through the shared durable agent lifecycle."""

import logging
import os
from datetime import timedelta
from uuid import uuid4

from api.db_router import MainRouter
from api.db_utils import rls_transaction
from api.models import AgentJob, CostConnection, Provider, Tenant, User
from api.rbac.permissions import get_providers, get_role
from architecture_evidence import agent_access as access
from architecture_evidence.contract import content_digest
from architecture_evidence.cost_explorer import KEY, MODE, CostError, compare_costs
from architecture_evidence.cost_transport import (
    CostStorage,
    billing_client,
    explain_costs,
    validate_billing_connection,
)
from architecture_evidence.threat_jobs import AgentJobConflict
from billiard.exceptions import SoftTimeLimitExceeded
from botocore.exceptions import (
    BotoCoreError,
    ClientError,
    ConnectionError,
    HTTPClientError,
)
from celery import shared_task
from django.db import IntegrityError, transaction
from django.db.models import F
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

_STATE = AgentJob.State
_ACTIVE = (_STATE.QUEUED, _STATE.RUNNING)
_WINDOW = timedelta(minutes=5)
_LEASE = timedelta(seconds=105)
_MAX_ATTEMPTS = 2
_ACCESS_ERRORS = {"AccessDenied", "AccessDeniedException", "UnauthorizedOperation"}
_SOURCE_ERRORS = {"DataUnavailableException", "BillingViewHealthStatusException"}
_TRANSIENT_ERRORS = {
    "LimitExceededException",
    "ThrottlingException",
    "TooManyRequestsException",
    "InternalServerException",
}
logger = logging.getLogger(__name__)


def enabled():
    return os.getenv("OSTYA_CLOUD_COST_ANALYST_ENABLED") == "true" and bool(
        os.getenv("OSTYA_COST_ARTIFACT_BUCKET")
    )


def visible_connections(tenant, providers):
    return CostConnection.objects.filter(
        tenant_id=tenant,
        provider_id__in=providers,
        provider__tenant_id=tenant,
        provider__provider=Provider.ProviderChoices.AWS,
        provider__connected=True,
        provider__is_deleted=False,
        account=F("provider__uid"),
        enabled=True,
    )


def _scope_digest(connection):
    return content_digest(
        [
            str(connection.pk),
            str(connection.tenant_id),
            str(connection.provider_id),
            connection.account,
            connection.role_arn,
            connection.external_id,
            connection.billing_view_arn,
        ]
    )


def start_cost_job(
    tenant, author, connection, key, *, periods, metric, month_to_date=False
):
    validate_billing_connection(connection)
    binding = _scope_digest(connection)
    projection = {"periods": periods, "metric": metric, "connection_digest": binding}
    if month_to_date:
        projection["period"] = "month_to_date"
    digest = content_digest([KEY, MODE, projection])
    query = {"tenant_id": tenant, "author_id": author, "idempotency_key": key}
    now = timezone.now()
    with rls_transaction(tenant):
        access.admit(tenant, author, KEY, key)
        prior = AgentJob.objects.filter(**query).first()
        if prior is not None:
            if prior.request_digest != digest:
                raise AgentJobConflict(
                    "Use a new request key for this cost comparison."
                )
            return prior
        try:
            with transaction.atomic():
                return access.create_admitted_job(
                    **query,
                    agent_key=KEY,
                    mode=MODE,
                    cost_connection=connection,
                    state=_STATE.QUEUED,
                    deadline_at=now + _WINDOW,
                    next_reconcile_at=now,
                    request_digest=digest,
                    input_digest=content_digest(projection),
                    projection=projection,
                    source_refs={"provider_id": str(connection.provider_id)},
                )
        except IntegrityError:
            prior = AgentJob.objects.filter(**query, request_digest=digest).first()
            if prior is not None:
                return prior
            raise AgentJobConflict("A cost comparison is already active.") from None


def cancel_cost_job(job):
    with rls_transaction(str(job.tenant_id)):
        current = AgentJob.objects.select_for_update().get(
            pk=job.pk, tenant_id=job.tenant_id, agent_key=KEY
        )
        if current.state in _ACTIVE:
            current.state = _STATE.CANCELLED
            current.save(update_fields=["state", "updated_at"])
        return current


def _authorised_connection(job):
    if not access.worker_allowed(job):
        return None
    author = (
        User.objects.using(MainRouter.admin_db)
        .filter(pk=job.author_id, is_active=True)
        .first()
    )
    if author is None or not enabled():
        return None
    try:
        role = get_role(author, str(job.tenant_id))
    except PermissionDenied:
        return None
    if not role.manage_billing:
        return None
    with rls_transaction(str(job.tenant_id)):
        providers = (
            Provider.objects.filter(tenant_id=job.tenant_id)
            if role.unlimited_visibility
            else get_providers(role)
        )
        connection = (
            visible_connections(job.tenant_id, providers)
            .filter(pk=job.cost_connection_id)
            .first()
        )
    if connection and _scope_digest(connection) == job.projection["connection_digest"]:
        return connection
    return None


def _claim(tenant, job_id):
    with rls_transaction(tenant):
        job = (
            AgentJob.objects.select_for_update()
            .filter(
                pk=job_id,
                tenant_id=tenant,
                agent_key=KEY,
                state__in=_ACTIVE,
                next_reconcile_at__lte=timezone.now(),
            )
            .first()
        )
        if not job:
            return None
        now = timezone.now()
        attempts = (job.execution or {}).get("attempts", 0)
        if job.deadline_at <= now or attempts >= _MAX_ATTEMPTS:
            job.state = _STATE.TIMED_OUT
            job.failure_code = "cost-timeout"
        else:
            job.state = _STATE.RUNNING
            job.attempt_id = uuid4()
            job.execution = {"attempts": attempts + 1}
            job.next_reconcile_at = min(now + _LEASE, job.deadline_at)
        job.save(
            update_fields=[
                "state",
                "failure_code",
                "attempt_id",
                "execution",
                "next_reconcile_at",
                "updated_at",
            ]
        )
        return job if job.state == _STATE.RUNNING else None


def _current(job, **changes):
    with rls_transaction(str(job.tenant_id)):
        match = AgentJob.objects.filter(
            pk=job.pk,
            tenant_id=job.tenant_id,
            agent_key=KEY,
            attempt_id=job.attempt_id,
            state=_STATE.RUNNING,
            deadline_at__gt=timezone.now(),
        )
        return access.transition(job, match, changes) if changes else match.exists()


def _error(job, code, *, needs_input=False):
    _current(
        job,
        state=_STATE.NEEDS_INPUT if needs_input else _STATE.FAILED,
        failure_code=code,
    )


def _retry(job):
    if job.execution["attempts"] >= _MAX_ATTEMPTS:
        _error(job, "cost-service-unavailable")
    else:
        _current(
            job,
            state=_STATE.QUEUED,
            next_reconcile_at=timezone.now() + timedelta(seconds=18),
        )


@shared_task(
    name="reconcile-cost-agent-job",
    queue="celery",
    soft_time_limit=96,
    time_limit=100,
    ignore_result=True,
)
def reconcile_cost_job(tenant, job_id):
    job = _claim(tenant, job_id)
    if not job:
        return
    connection = _authorised_connection(job)
    if not connection:
        _error(job, "cost-scope-revoked", needs_input=True)
        return
    try:
        report = compare_costs(
            billing_client(connection),
            account=connection.account,
            billing_view=connection.billing_view_arn,
            metric=job.projection["metric"],
            periods=job.projection["periods"],
            month_to_date=job.projection.get("period") == "month_to_date",
        )
        if not _current(job):
            return
        if _authorised_connection(job) is None:
            _error(job, "cost-scope-revoked", needs_input=True)
            return
        report["analysis"] = explain_costs(report, job.attempt_id)
        report["fetched_at"] = timezone.now().isoformat()
        if not _current(job):
            return
        if _authorised_connection(job) is None:
            _error(job, "cost-scope-revoked", needs_input=True)
            return
        try:
            version = CostStorage().put(job, report)
        except (BotoCoreError, ClientError):
            raise CostError("cost-artifact-unavailable") from None
        _current(
            job,
            state=_STATE.SUCCEEDED,
            result=report,
            report_version=version,
            report_digest=content_digest(report),
            evidence_time=timezone.now(),
        )
    except CostError as error:
        _error(
            job,
            error.code,
            needs_input=error.code in {"cost-data-unavailable", "cost-invalid-scope"},
        )
    except ClientError as error:
        code = error.response["Error"]["Code"]
        if code in _ACCESS_ERRORS:
            _error(job, "cost-access-denied", needs_input=True)
        elif code in _SOURCE_ERRORS:
            _error(job, "cost-data-unavailable", needs_input=True)
        elif (
            code in _TRANSIENT_ERRORS
            or error.response["ResponseMetadata"]["HTTPStatusCode"] >= 500
        ):
            _retry(job)
        else:
            _error(job, "cost-service-unavailable")
    except (ConnectionError, HTTPClientError, SoftTimeLimitExceeded):
        _retry(job)
    except BotoCoreError:
        logger.warning("Cost job %s failed to configure an AWS client", job.pk)
        _error(job, "cost-service-unavailable")


@shared_task(name="reconcile-cost-agent-jobs", queue="celery", ignore_result=True)
def reconcile_cost_jobs():
    tenants = Tenant.objects.using(MainRouter.admin_db).values_list("pk", flat=True)
    for tenant in tenants.iterator(chunk_size=100):
        with rls_transaction(str(tenant)):
            jobs = list(
                AgentJob.objects.filter(
                    tenant_id=tenant,
                    agent_key=KEY,
                    state__in=_ACTIVE,
                    next_reconcile_at__lte=timezone.now(),
                )
                .order_by("next_reconcile_at")
                .values_list("pk", flat=True)[:5]
            )
        for job_id in jobs:
            reconcile_cost_job.delay(str(tenant), str(job_id))
