"""Run from Celery beat or process_alerts. Each claim commits before any network I/O."""

import logging
import os
from datetime import timedelta
from urllib.parse import urlsplit

import boto3
from allauth.account.models import EmailAddress
from api import alerting
from api.db_router import MainRouter
from api.db_utils import rls_transaction
from api.models import (
    AlertEvaluation,
    AlertNotice,
    AlertRule,
    Scan,
    StateChoices,
    Tenant,
)
from botocore.config import Config
from botocore.exceptions import ClientError, EndpointConnectionError
from celery import shared_task
from django.db.models import Q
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
    if not rule.enabled or rule.updated_at > event.inserted_at:
        return None
    author = alerting.access(tenant, rule.author, manage=True)
    member = alerting.access(tenant, notice.recipient)
    expected = rule.recipients.get(str(notice.recipient))
    if not author or not member or not expected or member[0].email.lower() != expected:
        return None
    if not notice.providers or not set(notice.providers) <= author[1] & member[1]:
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


def deliver(tenant, key):
    mode = os.environ.get("OSTYA_ALERT_EMAIL_MODE", "disabled")
    with rls_transaction(str(tenant)):
        job = (
            AlertNotice.objects.select_for_update(of=("self",), skip_locked=True)
            .select_related("evaluation__rule")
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
        if not to:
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
        message_id = send(to, mode, job.summary)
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
                "pk", "trigger", "updated_at"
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
        seen = set(
            AlertEvaluation.objects.filter(
                tenant_id=tenant, inserted_at__gte=now - timedelta(days=3)
            ).values_list("rule_id", "event")
        )
    created = 0
    for key, trigger, since in rules:
        if trigger != "daily":
            for sid, at in scans:
                if at >= since and (key, "scan/" + str(sid)) not in seen:
                    created += alerting.evaluate(tenant, key, scan_id=sid)
        if trigger != "after_scan" and (key, "daily/" + day.isoformat()) not in seen:
            created += alerting.evaluate(tenant, key, day=day)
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
