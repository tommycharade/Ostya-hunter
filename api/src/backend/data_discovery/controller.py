"""One connection per workflow. Reconcile application and compute state independently."""

import json
from datetime import timedelta
from uuid import uuid4

from api.db_utils import rls_transaction
from api.discovery_models import ACTIVE
from api.models import DiscoveryAttempt, DiscoveryRun, DiscoverySource
from architecture_evidence.authorization import may_manage_scan
from botocore.exceptions import ClientError
from data_discovery.bindings import approved_scope
from data_discovery.service import audit, finish
from django.utils import timezone


def attest_task(b, run, attempt, ecs):
    """Bind one observed task before the callback can fetch source authority."""
    page = ecs.list_tasks(cluster=b["cluster"], startedBy=str(attempt.id))
    arns = page["taskArns"]
    if len(arns) != 1 or page.get("nextToken"):
        return
    info = ecs.describe_tasks(cluster=b["cluster"], tasks=arns)
    if info.get("failures") or len(info["tasks"]) != 1:
        return
    task = info["tasks"][0]
    if (
        task["taskArn"] != arns[0]
        or task["lastStatus"] != "RUNNING"
        or task["startedBy"] != str(attempt.id)
        or task["taskDefinitionArn"] != b["definition"]
        or not any(
            c["name"] == "scanner" and c.get("imageDigest") == b["digest"]
            for c in task["containers"]
        )
    ):
        return
    with rls_transaction(b["tenant"]):
        parent = (
            DiscoveryRun.objects.select_for_update()
            .filter(
                pk=run.pk,
                tenant_id=b["tenant"],
                state="PLANNING",
                source_id=run.source_id,
            )
            .first()
        )
        if parent:
            parent.attempts.filter(
                pk=attempt.pk,
                tenant_id=b["tenant"],
                state="CLAIMED",
                task="",
                deadline__gt=timezone.now(),
            ).update(task=arns[0], updated_at=timezone.now())


def reconcile(binding, b, sfn, ecs):
    # The durable attempt is committed before StartExecution. Replays use identical name and input.
    with rls_transaction(b["tenant"]):
        source = (
            DiscoverySource.objects.select_for_update()
            .filter(tenant_id=b["tenant"], binding=binding)
            .first()
        )
        if not source:
            return
        run = source.runs.select_for_update().filter(state__in=ACTIVE).first()
        if not run:
            return
        attempt = run.attempts.order_by("-inserted_at").first()
        try:
            changed = source.scope != approved_scope(b, source.resource)
        except ValueError:
            changed = True
        if (
            not source.enabled
            or not may_manage_scan(b["tenant"], run.actor, source.resource.provider)
            or changed
        ):
            run.state = "CANCEL_REQUESTED"
            run.save()
        if run.state == "CANCEL_REQUESTED" and (
            not attempt or attempt.state == "RETRYABLE_FAILURE"
        ):
            run.state = "CANCELLED"
            run.finished = timezone.now()
            run.coverage = "NONE"
            run.save()
            audit(source, run.actor, run.state, run)
            return
        if run.state == "REQUESTED":
            identity = uuid4()
            execution = (
                b["machine"].replace(":stateMachine:", ":execution:")
                + ":"
                + str(identity)
            )
            attempt = DiscoveryAttempt.objects.create(
                id=identity,
                tenant_id=b["tenant"],
                run=run,
                execution=execution,
                deadline=timezone.now()
                + timedelta(
                    seconds=(run.policy.settings["seconds"] if run.policy_id else 120)
                    + 300
                ),
            )
            run.state = "PLANNING"
            run.save()
    if not attempt:
        return
    stopping = run.state == "CANCEL_REQUESTED" or timezone.now() >= attempt.deadline
    try:
        state = sfn.describe_execution(executionArn=attempt.execution)["status"]
    except ClientError as exc:
        if exc.response["Error"]["Code"] != "ExecutionDoesNotExist":
            raise
        if not stopping:
            try:
                sfn.start_execution(
                    stateMachineArn=b["machine"],
                    name=str(attempt.id),
                    input=json.dumps({"run": str(run.id), "attempt": str(attempt.id)}),
                )
            except ClientError as err:
                if err.response["Error"]["Code"] != "ExecutionAlreadyExists":
                    raise
            return
        state = "MISSING"
    if state == "RUNNING" and not stopping:
        if run.state == "PLANNING" and not attempt.task:
            attest_task(b, run, attempt, ecs)
        return
    if state == "RUNNING":
        sfn.stop_execution(executionArn=attempt.execution)
    tasks = ecs.list_tasks(cluster=b["cluster"], startedBy=str(attempt.id))["taskArns"]
    if attempt.task and attempt.task not in tasks:
        tasks.append(attempt.task)
    if tasks:
        info = ecs.describe_tasks(cluster=b["cluster"], tasks=tasks)
        if info.get("failures") or len(info["tasks"]) != len(tasks):
            return
        live = [task for task in info["tasks"] if task["lastStatus"] != "STOPPED"]
        for task in live:
            if (
                task["startedBy"] != str(attempt.id)
                or task["taskDefinitionArn"] != b["definition"]
            ):
                raise ValueError("Unexpected task identity")
            ecs.stop_task(cluster=b["cluster"], task=task["taskArn"])
        if live:
            return
        success = (
            not stopping
            and state == "SUCCEEDED"
            and len(tasks) == 1
            and all(
                task["taskArn"] == attempt.task
                and task["taskDefinitionArn"] == b["definition"]
                and task["startedBy"] == str(attempt.id)
                and any(
                    c["name"] == "scanner"
                    and c.get("exitCode") == 0
                    and c.get("imageDigest") == b["digest"]
                    for c in task["containers"]
                )
                for task in info["tasks"]
            )
        )
    else:
        success = False
    if state == "RUNNING" or (
        not tasks and timezone.now() < attempt.updated_at + timedelta(seconds=60)
    ):
        return
    with rls_transaction(b["tenant"]):
        source = DiscoverySource.objects.select_for_update().get(pk=source.id)
        run = DiscoveryRun.objects.select_for_update().get(source=source, id=run.id)
        attempt.refresh_from_db()
        if run.state not in ACTIVE or attempt.state not in (
            "CLAIMED",
            "RUNNING",
            "FINALISING",
        ):
            return
        # Only retry failed launches. Never silently re-read committed units or reset their budget.
        if (
            not success
            and attempt.state == "CLAIMED"
            and run.state != "CANCEL_REQUESTED"
            and run.attempts.count() < 2
        ):
            attempt.state = "RETRYABLE_FAILURE"
            attempt.save()
            run.state = "REQUESTED"
            run.save()
            return
        finish(run, attempt, success)
