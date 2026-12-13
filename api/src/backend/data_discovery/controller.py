"""One connection per workflow. Reconcile application and compute state independently."""

import json
from datetime import timedelta
from uuid import uuid4

from api.db_utils import rls_transaction
from api.discovery_models import ACTIVE
from api.models import DiscoveryAttempt, DiscoveryRun, DiscoverySource
from architecture_evidence.agent_access import policy_for
from botocore.exceptions import ClientError
from data_discovery.access import may_manage_scan
from data_discovery.bindings import approved_scope
from data_discovery.registry import permitted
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


def authorised(source, run, b):
    if source.scope.get("managed") and (
        run.context.get("runtime") != b.get("runtime")
        or (run.intent == "validate" and run.context.get("probe_confirmed") is not True)
    ):
        return False
    if b.get("drain") or not permitted(source, run.intent):
        return False
    try:
        if approved_scope(b, source.resource) != source.scope:
            return False
    except (KeyError, ValueError):
        return False
    return may_manage_scan(b["tenant"], run.actor, source.resource.provider, run.intent)


def start_if_current(b, run, attempt, sfn):
    # Freeze, cancellation and launch share the same lock order. The durable
    # attempt was committed separately, so a lost response is safe to replay.
    with rls_transaction(b["tenant"]):
        policy_for(b["tenant"], lock=True)
        source = DiscoverySource.objects.select_for_update().get(pk=run.source_id)
        current = source.runs.select_for_update().get(pk=run.pk)
        if (
            current.state != "PLANNING"
            or not authorised(source, current, b)
            or not current.attempts.filter(
                pk=attempt.pk, state="CLAIMED", deadline__gt=timezone.now()
            ).exists()
        ):
            return
        try:
            sfn.start_execution(
                stateMachineArn=b["machine"],
                name=str(attempt.id),
                input=json.dumps({"run": str(run.id), "attempt": str(attempt.id)}),
            )
        except ClientError as err:
            if err.response["Error"]["Code"] != "ExecutionAlreadyExists":
                raise


def reconcile(binding, b, sfn, ecs):
    # The durable attempt is committed before StartExecution. Replays use identical name and input.
    with rls_transaction(b["tenant"]):
        policy_for(b["tenant"], lock=True)
        source = (
            DiscoverySource.objects.select_for_update()
            .filter(tenant_id=b["tenant"], binding=binding)
            .first()
        )
        if not source or (
            source.scope.get("managed")
            and not b.get("drain")
            and source.scope.get("runtime") != b.get("runtime")
        ):
            # An older poll cannot cancel work on a replacement runtime.
            return
        run = source.runs.select_for_update().filter(state__in=ACTIVE).first()
        if not run:
            return
        attempt = run.attempts.order_by("-inserted_at").first()
        if not authorised(source, run, b):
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
                runtime={
                    key: b[key]
                    for key in ("cluster", "definition", "region", "digest")
                    if key in b
                },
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
    if attempt.runtime:
        # Always inspect the originally launched runtime even after rotation.
        b = {**b, **attempt.runtime}
    stopping = run.state == "CANCEL_REQUESTED" or timezone.now() >= attempt.deadline
    try:
        state = sfn.describe_execution(executionArn=attempt.execution)["status"]
    except ClientError as exc:
        if exc.response["Error"]["Code"] != "ExecutionDoesNotExist":
            raise
        if not stopping:
            start_if_current(b, run, attempt, sfn)
            return
        state = "MISSING"
    if state == "RUNNING" and not stopping:
        if run.state == "PLANNING" and not attempt.task:
            attest_task(b, run, attempt, ecs)
        return
    if state == "RUNNING":
        sfn.stop_execution(executionArn=attempt.execution)
    page = ecs.list_tasks(cluster=b["cluster"], startedBy=str(attempt.id))
    tasks = list(page["taskArns"])
    # A single task is expected. Incomplete discovery is never proof of stop.
    if page.get("nextToken") or len(tasks) > 1:
        return
    if attempt.task and attempt.task not in tasks:
        tasks.append(attempt.task)
    if tasks:
        info = ecs.describe_tasks(cluster=b["cluster"], tasks=tasks)
        if info.get("failures") or len(info["tasks"]) != len(tasks):
            return
        if len(tasks) != 1 or any(
            task["taskArn"] not in tasks
            or task["startedBy"] != str(attempt.pk)
            or task["taskDefinitionArn"] != b["definition"]
            for task in info["tasks"]
        ):
            return
        live = [task for task in info["tasks"] if task["lastStatus"] != "STOPPED"]
        for task in live:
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
    # A missing managed task is ambiguous even after the legacy grace period.
    if source.scope.get("managed") and (
        not tasks or state not in {"SUCCEEDED", "FAILED", "TIMED_OUT", "ABORTED"}
    ):
        return
    if run.state == "CANCEL_REQUESTED" and (
        not tasks or state not in {"SUCCEEDED", "FAILED", "TIMED_OUT", "ABORTED"}
    ):
        return
    if state == "RUNNING" or (
        not tasks and timezone.now() < attempt.updated_at + timedelta(seconds=60)
    ):
        return
    with rls_transaction(b["tenant"]):
        policy_for(b["tenant"], lock=True)
        source = DiscoverySource.objects.select_for_update().get(pk=source.id)
        run = DiscoveryRun.objects.select_for_update().get(source=source, id=run.id)
        attempt.refresh_from_db()
        if run.state not in ACTIVE or attempt.state not in (
            "CLAIMED",
            "RUNNING",
            "FINALISING",
        ):
            return
        publish = authorised(source, run, b)
        if not publish or run.state == "CANCEL_REQUESTED":
            if not tasks or state not in {
                "SUCCEEDED",
                "FAILED",
                "TIMED_OUT",
                "ABORTED",
            }:
                return
            run.state = "CANCEL_REQUESTED"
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
        finish(run, attempt, success, publish=publish)
