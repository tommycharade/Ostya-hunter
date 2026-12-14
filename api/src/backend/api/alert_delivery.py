"""Run from Celery beat or process_alerts. Each claim commits before any network I/O."""

import logging
import os
from datetime import timedelta
from urllib.parse import urlsplit

import boto3
from allauth.account.models import EmailAddress
from api import alert_operations, alert_ownership, alerting
from api.db_router import MainRouter
from api.db_utils import rls_transaction
from api.models import (
    AlertEvaluation,
    AlertNotice,
    AlertRule,
    RealtimeConnection,
    Scan,
    StateChoices,
    Tenant,
)
from botocore.config import Config
from botocore.exceptions import ClientError, EndpointConnectionError
from celery import shared_task
from django.db.models import Func, Q, UUIDField
from django.db.models.functions import Coalesce
from django.utils import timezone

logger = logging.getLogger(__name__)
SIMULATOR = "success@simulator.amazonses.com"


def due():
    return Q(email_status="queued") | Q(
        email_status="retry", retry_at__lte=timezone.now()
    )


def verified(user, email):
    return (
        EmailAddress.objects.using(MainRouter.admin_db)
        .filter(user_id=user.pk, email__iexact=email, verified=True)
        .exists()
    )


def destination(tenant, notice, mode):
    event = notice.evaluation
    rule = event.rule
    if not rule.enabled or rule.effective_since > event.inserted_at:
        return None
    authority = alert_ownership.grant(rule)
    member = alerting.access(tenant, notice.recipient)
    expected = rule.recipients.get(str(notice.recipient))
    if (
        not authority
        or not member
        or not expected
        or member[0].email.lower() != expected
    ):
        return None
    if not notice.providers or not set(notice.providers) <= authority[0] & member[1]:
        return None
    if mode == "simulator":
        return SIMULATOR
    if mode == "ses" and verified(member[0], expected):
        return expected
    return None


def send(destination, mode, summary):
    sender = os.environ["OSTYA_ALERT_FROM"]
    region = os.environ["OSTYA_ALERT_SES_REGION"]
    if mode == "simulator":
        if destination != SIMULATOR:
            raise ValueError("Invalid test recipient")
        body = "Ostya alert delivery test. No customer data is included."
    else:
        root = os.environ["OSTYA_ALERT_ORIGIN"]
        url = urlsplit(root)
        if (
            mode != "ses"
            or url.scheme != "https"
            or not url.hostname
            or url.username
            or url.password
            or url.path not in ("", "/")
            or url.query
            or url.fragment
        ):
            raise ValueError("Invalid alert origin")
        body = (
            f"{summary['finding_count_total']} matching failures. Highest severity: {summary['top_severity']}.\n"
            f"Sign in to review your alerts: {root.rstrip('/')}/alerts/inbox"
        )
    ses = boto3.session.Session().client(
        "sesv2",
        region_name=region,
        config=Config(
            retries={"total_max_attempts": 1}, connect_timeout=4, read_timeout=10
        ),
    )
    return ses.send_email(
        FromEmailAddress=sender,
        Destination={"ToAddresses": [destination]},
        Content={
            "Simple": {
                "Subject": {"Data": "Ostya security alert"},
                "Body": {"Text": {"Data": body}},
            }
        },
    )["MessageId"]


def delivery_summary(tenant, notice):
    if notice.summary.get("observations"):
        from api.realtime.dispatch import outgoing

        return outgoing(tenant, notice)
    # A null snapshot (legacy queued notice) yields no rows. Never substitute
    # newly eligible findings, even if their number and severity are identical.
    original = (
        AlertNotice.objects.filter(tenant_id=tenant, pk=notice.pk)
        .annotate(
            match_id=Func(
                "delivery_finding_ids", function="unnest", output_field=UUIDField()
            )
        )
        .values("match_id")
    )
    scans = alerting.completed(tenant, notice.providers).values("id")
    data, _, _ = alerting.summary(
        tenant, scans, notice.evaluation.rule.condition["filter"], restrict_to=original
    )
    return data


def deliver(tenant, key):
    mode = os.environ.get("OSTYA_ALERT_EMAIL_MODE", "disabled")
    with rls_transaction(str(tenant)):
        job = (
            AlertNotice.objects.select_for_update(of=("self",), skip_locked=True)
            .select_related("evaluation__rule")
            .defer("delivery_finding_ids")
            .filter(
                due(),
                tenant_id=tenant,
                pk=key,
                evaluation__tenant_id=tenant,
                evaluation__rule__tenant_id=tenant,
            )
            .first()
        )
        if not job:
            return
        to = destination(tenant, job, mode)
        outgoing = delivery_summary(tenant, job) if to else None
        if not outgoing or not outgoing["finding_count_total"]:
            job.email_status = "in_app_only" if mode == "disabled" else "suppressed"
            job.save(update_fields=["email_status", "updated_at"])
            return
        job.email_status = "sending"
        job.attempts += 1
        job.save(update_fields=["attempts", "email_status", "updated_at"])
    # Never blindly replay an ambiguous response. SES has no client idempotency token.
    message_id = ""
    retry = False
    try:
        message_id = send(to, mode, outgoing)
        status = "simulated" if mode == "simulator" else "accepted"
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code")
        retry = code in {
            "Throttling",
            "TooManyRequestsException",
            "ThrottlingException",
            "LimitExceededException",
        }
        status = (
            "failed"
            if exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode", 400) < 500
            else "unknown"
        )
    except EndpointConnectionError:
        retry = True
        status = "failed"
    except (ValueError, KeyError):
        status = "failed"
    except Exception:
        status = "unknown"
    next_try = None
    if retry and job.attempts < 3:
        status = "retry"
        next_try = timezone.now() + timedelta(minutes=2**job.attempts)
    with rls_transaction(str(tenant)):
        AlertNotice.objects.filter(
            tenant_id=tenant, pk=key, email_status="sending", attempts=job.attempts
        ).update(
            email_status=status,
            message_id=message_id,
            retry_at=next_try,
            updated_at=timezone.now(),
        )


def reconcile(tenant):
    now = timezone.now()
    day = now.date() - timedelta(days=1)
    with rls_transaction(str(tenant)):
        rules = list(
            AlertRule.objects.filter(tenant_id=tenant, enabled=True).values_list(
                "pk", "trigger", Coalesce("policy_changed_at", "updated_at")
            )
        )
        scans = (
            list(
                Scan.objects.filter(
                    tenant_id=tenant,
                    state=StateChoices.COMPLETED,
                    completed_at__gte=now - timedelta(hours=48),
                ).values_list("pk", "completed_at")
            )
            if rules
            else []
        )
        monitored = list(
            Scan.objects.filter(
                tenant_id=tenant,
                id__in=[sid for sid, _ in scans],
                provider_id__in=RealtimeConnection.objects.filter(
                    tenant_id=tenant, provider__tenant_id=tenant, policy__entitled=True
                ).values("provider_id"),
            )
            .order_by("completed_at")
            .values_list("id", flat=True)
        )
        seen = set(
            AlertEvaluation.objects.filter(
                tenant_id=tenant, inserted_at__gte=now - timedelta(days=3)
            ).values_list("rule_id", "event")
        )
    from api.realtime import dispatch, journey

    for sid in monitored:
        journey.ingest_scan(tenant, sid)
    created = dispatch.drain(tenant)
    failure = None
    for key, trigger, since in rules:
        try:
            _check = _reconcile_rule(tenant, key, trigger, since, scans, seen, day)
            created += _check
        except Exception as exc:
            with rls_transaction(str(tenant)):
                row = AlertRule.objects.filter(tenant_id=tenant, pk=key)
                previous = row.values_list("processing", flat=True).first() or {}
                row.update(
                    processing={
                        **previous,
                        "error": True,
                        "last_success": previous.get("last_success")
                        if previous.get("error")
                        else previous.get("checked_at"),
                        "checked_at": now.isoformat(),
                    }
                )
            failure = exc
    with rls_transaction(str(tenant)):
        outbox = AlertNotice.objects.filter(tenant_id=tenant)
        outbox.filter(
            email_status="sending", updated_at__lt=now - timedelta(minutes=15)
        ).update(email_status="unknown")
        jobs = list(
            outbox.filter(due())
            .order_by("inserted_at")
            .values_list("pk", flat=True)[:100]
        )
    for key in jobs:
        deliver(tenant, key)
    if failure:
        raise failure
    return created


def _reconcile_rule(tenant, key, trigger, since, scans, seen, day):
    created = 0
    if trigger != "daily":
        for sid, at in scans:
            if at >= since and (key, "scan/" + str(sid)) not in seen:
                created += alerting.evaluate(tenant, key, scan_id=sid)
    if trigger != "after_scan" and (key, "daily/" + day.isoformat()) not in seen:
        created += alerting.evaluate(tenant, key, day=day)
    with rls_transaction(str(tenant)):
        rule = AlertRule.objects.filter(tenant_id=tenant, pk=key, enabled=True).first()
        if rule:
            alert_operations.capture(rule)
    return created


@shared_task(name="reconcile-ostya-alerts", queue="celery", ignore_result=True)
def tick():
    created = failures = 0
    for tenant in (
        Tenant.objects.using(MainRouter.admin_db)
        .values_list("pk", flat=True)
        .iterator()
    ):
        try:
            created += reconcile(tenant)
        except Exception as exc:
            logger.error("Alert processing failed (%s)", type(exc).__name__)
            failures += 1
    return created, failures
