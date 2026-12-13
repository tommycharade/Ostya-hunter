"""Freeze access before deleting private agent data. Cleanup is retryable."""

import json
import os
import re
from datetime import timedelta
from uuid import UUID

import boto3
from api.db_utils import rls_transaction
from api.models import (
    AgentJob,
    AgentPolicy,
    AgentSource,
    CostConnection,
    DiscoverySource,
)
from architecture_evidence.agent_access import COST, record
from architecture_evidence.agent_storage import FAMILIES
from botocore.config import Config
from data_discovery import lifecycle as discovery
from django.db.models import Q
from django.utils import timezone

State = AgentJob.State
QUIET_PERIOD = timedelta(hours=1)


class PendingCleanup(RuntimeError):
    """Keep the tombstone and retry without exposing credentials or object names."""


def freeze(tenant):
    with rls_transaction(str(tenant)):
        policy, _ = AgentPolicy.objects.select_for_update().get_or_create(
            tenant_id=tenant
        )
        discovery.disable(DiscoverySource.objects.filter(tenant_id=tenant))
        if policy.discovery:
            policy.discovery = {}
            policy.save(update_fields=["discovery", "updated_at"])
        if policy.lifecycle != "active":
            return
        now = timezone.now()
        policy.lifecycle = "frozen"
        policy.frozen_at = now
        policy.rules = {}
        policy.save()
        CostConnection.objects.filter(tenant_id=tenant).update(
            enabled=False, external_id=""
        )
        AgentSource.objects.filter(tenant_id=tenant).update(enabled=False, binding={})
        jobs = AgentJob.objects.filter(tenant_id=tenant)
        jobs.filter(
            Q(state=State.QUEUED)
            | Q(agent_key=COST, state__in=[State.DISPATCHING, State.RUNNING])
        ).update(state=State.CANCELLED, updated_at=now)
        jobs.filter(state__in=[State.DISPATCHING, State.RUNNING]).update(
            state=State.CANCEL_REQUESTED,
            termination_status="pending",
            next_reconcile_at=now,
            updated_at=now,
        )
        record(tenant, None, "platform", "frozen")


def deletion_ready(tenant):
    with rls_transaction(str(tenant)):
        if (
            AgentPolicy.objects.filter(tenant_id=tenant)
            .exclude(lifecycle="purged")
            .exists()
        ):
            return False
        return discovery.drained(tenant) and not any(
            model.objects.filter(tenant_id=tenant).exists()
            for model in (AgentJob, CostConnection, AgentSource, DiscoverySource)
        )


def _prefix(family, tenant):
    if family not in FAMILIES:
        raise PendingCleanup
    return f"{family}/{UUID(str(tenant))}/"


def erase_versions(client, bucket, family, tenant):
    prefix = _prefix(family, tenant)
    # Restart at the first page after deletion. Never skip a version or a delete marker.
    for _ in range(1000):
        page = client.list_object_versions(Bucket=bucket, Prefix=prefix, MaxKeys=1000)
        batch = []
        for row in page.get("Versions", []) + page.get("DeleteMarkers", []):
            if not row["Key"].startswith(prefix) or not row["VersionId"]:
                raise PendingCleanup
            batch.append({"Key": row["Key"], "VersionId": row["VersionId"]})
        if not batch:
            if page.get("IsTruncated"):
                raise PendingCleanup
            return
        if client.delete_objects(
            Bucket=bucket, Delete={"Objects": batch, "Quiet": True}
        ).get("Errors"):
            raise PendingCleanup
    raise PendingCleanup


def erase_archive(family, tenant):
    """Runs under a separately provisioned deletion identity, never the API."""
    archive = json.loads(os.environ["OSTYA_AGENT_ARCHIVES"])
    buckets = archive.get(family)
    if not isinstance(buckets, list) or not buckets:
        raise PendingCleanup
    prefix = _prefix(family, tenant)
    io = Config(connect_timeout=3, read_timeout=10, retries={"total_max_attempts": 2})
    for bucket in buckets:
        if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]", bucket):
            raise PendingCleanup
        arn = f"arn:aws:s3:::{bucket}"
        statements = [
            {
                "Effect": "Allow",
                "Action": "s3:ListBucketVersions",
                "Resource": arn,
                "Condition": {"StringEquals": {"s3:prefix": prefix}},
            },
            {
                "Effect": "Allow",
                "Action": "s3:DeleteObjectVersion",
                "Resource": arn + "/" + prefix + "*",
            },
        ]
        creds = boto3.client("sts", region_name="eu-west-2", config=io).assume_role(
            RoleArn=os.environ["OSTYA_AGENT_PURGE_ROLE_ARN"],
            DurationSeconds=900,
            RoleSessionName=f"purge-{tenant}",
            Policy=json.dumps({"Version": "2012-10-17", "Statement": statements}),
        )["Credentials"]
        client = boto3.client(
            "s3",
            region_name="eu-west-2",
            config=io,
            aws_access_key_id=creds["AccessKeyId"],
            aws_secret_access_key=creds["SecretAccessKey"],
            aws_session_token=creds["SessionToken"],
        )
        erase_versions(client, bucket, family, tenant)


def _drained(tenant):
    return discovery.drained(tenant) and (
        not AgentJob.objects.filter(tenant_id=tenant)
        .filter(
            Q(
                state__in=[
                    State.QUEUED,
                    State.RUNNING,
                    State.DISPATCHING,
                    State.CANCEL_REQUESTED,
                ]
            )
            | Q(termination_status__in=["failed", "pending"])
        )
        .exists()
    )


def purge(tenant, clean=erase_archive):
    with rls_transaction(str(tenant)):
        policy = AgentPolicy.objects.get(tenant_id=tenant)
        if policy.lifecycle == "purged":
            return
        if (
            policy.lifecycle != "frozen"
            or not policy.frozen_at
            or timezone.now() < policy.frozen_at + QUIET_PERIOD
            or not _drained(tenant)
        ):
            raise PendingCleanup
    for family in sorted(FAMILIES):
        clean(family, tenant)
    with rls_transaction(str(tenant)):
        policy = AgentPolicy.objects.select_for_update().get(tenant_id=tenant)
        if policy.lifecycle == "purged":
            return
        if policy.lifecycle != "frozen" or not _drained(tenant):
            raise PendingCleanup
        for model in (AgentJob, CostConnection, AgentSource, DiscoverySource):
            model.objects.filter(tenant_id=tenant).delete()
        policy.lifecycle = "purged"
        policy.save(update_fields=["lifecycle", "updated_at"])
        record(tenant, None, "platform", "purged")
