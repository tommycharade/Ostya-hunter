"""Capture deployed AWS event bindings without retaining events or workflow inputs."""

import json
import re
from copy import deepcopy
from datetime import UTC, datetime
from itertools import islice
from time import monotonic

from architecture_evidence.contract import (
    content_digest,
    relationship_id,
    resource_id,
    validate_snapshot,
)
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError, UnknownEndpointError

_CONFIG = Config(connect_timeout=3, read_timeout=5, retries={"total_max_attempts": 1})
_SERVICES = ("events", "lambda", "sqs", "stepfunctions")
_PAGE = 30
_REQUEST_BUDGET = 260
_TIME_BUDGET = 80
_NATIVE_KEY = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,159}")
_ARN = re.compile(
    r"arn:[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]+:[0-9]{12}:[A-Za-z0-9_.:/-]{1,700}"
)
_WORKFLOW_TYPES = {"Task", "Choice", "Pass", "Wait", "Succeed", "Fail"}
_DENIALS = {"AccessDenied", "AccessDeniedException", "UnauthorizedOperation"}
_PAGING = {
    "events": ("Limit", "NextToken", "NextToken"),
    "lambda": ("MaxItems", "Marker", "NextMarker"),
    "sqs": ("MaxResults", "NextToken", "NextToken"),
    "stepfunctions": ("maxResults", "nextToken", "nextToken"),
}


def _response_state(data):
    state = str(data).lower()
    return state if state in {"enabled", "disabled"} else "other"


def _read_failure(error):
    return "denied" if error.response["Error"]["Code"] in _DENIALS else "failed"


def _integer(value, *, default=None):
    if type(value) is int and 0 <= value <= 99999999:
        return value
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,8}", value):
        return int(value)
    return default


class _Region:
    def __init__(self, session, output, region, budget):
        self.session = session
        self.output = output
        self.region = region
        self.account = output["source"]["accountId"]
        self.budget = budget
        self.clients = {}
        self.resources = {}
        self.queues = {}
        self.fact_ids = set()
        self.edge_ids = set()

    def _client(self, service):
        if service not in self.clients:
            self.clients[service] = self.session.client(
                service, region_name=self.region, config=_CONFIG
            )
        return self.clients[service]

    def gap(self, read, reason, source=None, target=None):
        entry = {"readId": read, "reason": reason}
        if source:
            entry["source"] = source
        if self._scoped_arn(target):
            entry["target"] = target
        self.output["gaps"].append(entry)

    def read(self, service, operation, key=None, *, scope=None, **params):
        read_id = (
            f"{self.region}-events-" + content_digest([service, operation, scope])[:32]
        )
        read = {
            "id": read_id,
            "region": self.region,
            "service": service,
            "source": "provider",
            "operation": "".join(part.title() for part in operation.split("_")),
            "status": "skipped",
        }
        self.output["coverage"].append(read)
        if self.budget["remaining"] < 1 or monotonic() >= self.budget["deadline"]:
            self.gap(read_id, "coverage-limit")
            return read_id, []

        try:
            client = self._client(service)
            if key is None:
                self.budget["remaining"] -= 1
                rows = [getattr(client, operation)(**params)]
            else:
                rows = self._pages(read_id, service, client, operation, key, params)
        except ClientError as error:
            read["status"] = _read_failure(error)
            return read_id, []
        except UnknownEndpointError:
            read["status"] = "unsupported"
            return read_id, []
        except BotoCoreError:
            read["status"] = "failed"
            return read_id, []

        if len(rows) > _PAGE:
            self.gap(read_id, "coverage-limit")
        rows = rows[:_PAGE]
        read["status"] = "collected" if rows else "empty"
        read["count"] = len(rows)
        return read_id, rows

    def _pages(self, read, service, client, operation, key, params):
        limit_field, input_token, output_token = _PAGING[service]
        request = getattr(client, operation)
        rows = []
        tokens = set()
        while True:
            self.budget["remaining"] -= 1
            page = request(**params, **{limit_field: _PAGE - len(rows)})
            rows.extend(page.get(key, []))
            token = page.get(output_token)
            if not token:
                break
            if (
                len(rows) >= _PAGE
                or self.budget["remaining"] < 1
                or monotonic() >= self.budget["deadline"]
                or token in tokens
            ):
                self.gap(read, "coverage-limit")
                break
            tokens.add(token)
            params[input_token] = token
        return rows

    def _scoped_arn(self, arn):
        if not isinstance(arn, str) or not _ARN.fullmatch(arn):
            return False
        return arn.split(":")[3:5] == [self.region, self.account]

    def resource(self, read, native_id, service, kind, *, derived=False):
        if not derived and not self._scoped_arn(native_id):
            self.gap(read, "unresolved-target")
            return None
        if native_id in self.resources:
            return self.resources[native_id]
        identity = resource_id(
            "aws", self.account, self.region, service, kind, native_id
        )
        self.resources[native_id] = identity
        self.output["resources"].append(
            {
                "id": identity,
                "accountId": self.account,
                "region": self.region,
                "service": service,
                "kind": kind,
                "nativeId": native_id,
                "evidence": [self._fact(read, [native_id, kind])],
            }
        )
        return identity

    def _fact(self, read, fields):
        digest = content_digest(fields)
        fact = "f-" + content_digest([read, digest])
        if fact not in self.fact_ids:
            self.fact_ids.add(fact)
            self.output["evidence"].append(
                {"id": fact, "readId": read, "digest": digest}
            )
        return fact

    def target(self, arn):
        if not self._scoped_arn(arn):
            return None, None
        if arn in self.resources:
            return self.resources[arn], None
        parts = arn.split(":")
        if (
            parts[2] == "lambda"
            and len(parts) == 8
            and _NATIVE_KEY.fullmatch(parts[-1])
        ):
            return self.resources.get(":".join(parts[:-1])), parts[-1]
        return None, None

    def binding(self, read, source, target, kind, qualifier, settings=None):
        identity = relationship_id(source, target, kind, qualifier)
        if identity in self.edge_ids:
            return
        self.edge_ids.add(identity)
        edge = {
            "id": identity,
            "source": source,
            "target": target,
            "kind": kind,
            "qualifier": qualifier,
            "evidence": [self._fact(read, [source, target, kind, qualifier, settings])],
        }
        if settings:
            edge["settings"] = settings
        self.output["relationships"].append(edge)

    def join(self, read, source, arn, kind, qualifier, settings=None):
        target, alias = self.target(arn)
        if target is None:
            self.gap(read, "unresolved-target", source, arn)
            return
        if alias:
            settings = {**(settings or {}), "targetQualifier": alias}
            qualifier = f"{qualifier}/to/{alias}"
        self.binding(read, source, target, kind, qualifier, settings)


def _capture_queues(region):
    read, urls = region.read("sqs", "list_queues", "QueueUrls")
    redrives = []
    url_prefix = re.compile(
        rf"https://sqs\.{re.escape(region.region)}\.amazonaws\.com(?:\.cn)?/{region.account}/[A-Za-z0-9_.-]+"
    )
    for url in dict.fromkeys(urls):
        if not url_prefix.fullmatch(url):
            region.gap(read, "unsupported-configuration")
            continue
        details, records = region.read(
            "sqs",
            "get_queue_attributes",
            scope=url,
            QueueUrl=url,
            AttributeNames=["QueueArn", "RedrivePolicy"],
        )
        if not records:
            continue
        fields = records[0].get("Attributes", {})
        queue_arn = fields.get("QueueArn")
        queue = region.resource(details, queue_arn, "sqs", "queue")
        if queue is not None:
            region.queues[url] = queue_arn
            if policy := fields.get("RedrivePolicy"):
                redrives.append((details, queue, policy))
    for read, queue, policy in redrives:
        try:
            fields = json.loads(policy)
        except (json.JSONDecodeError, RecursionError):
            fields = None
        if not isinstance(fields, dict):
            region.gap(read, "unsupported-configuration", queue)
            continue
        threshold = _integer(fields.get("maxReceiveCount"))
        settings = {"maxReceiveCount": threshold} if threshold else None
        region.join(
            read,
            queue,
            fields.get("deadLetterTargetArn"),
            "failure",
            "sqs-redrive",
            settings,
        )


def _capture_functions(region):
    read, functions = region.read("lambda", "list_functions", "Functions")
    return {
        row["FunctionArn"]: identity
        for row in functions
        if (
            identity := region.resource(
                read, row.get("FunctionArn"), "lambda", "function"
            )
        )
    }


def _capture_lambda_routes(region, functions):
    read, mappings = region.read(
        "lambda", "list_event_source_mappings", "EventSourceMappings"
    )
    for mapping in mappings:
        source = region.resources.get(mapping.get("EventSourceArn"))
        mapping_id = mapping.get("UUID", "")
        if source is None or not _NATIVE_KEY.fullmatch(mapping_id):
            region.gap(read, "unresolved-target", target=mapping.get("EventSourceArn"))
            continue
        region.join(
            read,
            source,
            mapping.get("FunctionArn"),
            "event",
            f"mapping/{mapping_id}",
            {"state": _response_state(mapping.get("State"))},
        )

    for arn, function in functions.items():
        read, configs = region.read(
            "lambda",
            "list_function_event_invoke_configs",
            "FunctionEventInvokeConfigs",
            scope=arn,
            FunctionName=arn,
        )
        for config in configs:
            source, alias = region.target(config.get("FunctionArn"))
            if source != function:
                region.gap(read, "unresolved-target", function)
                continue
            destination = (
                config.get("DestinationConfig", {})
                .get("OnFailure", {})
                .get("Destination")
            )
            if destination:
                retries = _integer(config.get("MaximumRetryAttempts"))
                settings = {"maxAttempts": retries} if retries is not None else {}
                if alias:
                    settings["sourceQualifier"] = alias
                region.join(
                    read,
                    function,
                    destination,
                    "failure",
                    f"lambda-async-failure/{alias or 'unqualified'}",
                    settings,
                )


def _capture_buses(region):
    read, buses = region.read("events", "list_event_buses", "EventBuses")
    for bus in buses:
        name = bus.get("Name", "")
        source = region.resource(read, bus.get("Arn"), "events", "event-bus")
        if source is None:
            continue
        if not _NATIVE_KEY.fullmatch(name):
            region.gap(read, "unsupported-configuration", source)
            continue
        region.gap(read, "upstream-unverified", source)
        rules_read, rules = region.read(
            "events", "list_rules", "Rules", scope=source, EventBusName=name
        )
        for rule in rules:
            rule_name = rule.get("Name", "")
            if not _NATIVE_KEY.fullmatch(rule_name):
                region.gap(rules_read, "unsupported-configuration", source)
                continue
            targets_read, targets = region.read(
                "events",
                "list_targets_by_rule",
                "Targets",
                scope=[source, rule_name],
                EventBusName=name,
                Rule=rule_name,
            )
            state = _response_state(rule.get("State"))
            if rule.get("State") == "ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS":
                state = "enabled"
            for row in targets:
                target_id = row.get("Id", "")
                if not _NATIVE_KEY.fullmatch(target_id):
                    region.gap(targets_read, "unsupported-configuration", source)
                    continue
                qualifier = f"rule/{rule_name}/{target_id}"
                settings = {"state": state}
                attempts = _integer(
                    row.get("RetryPolicy", {}).get("MaximumRetryAttempts")
                )
                if attempts is not None:
                    settings["maxAttempts"] = attempts
                region.join(
                    targets_read, source, row.get("Arn"), "event", qualifier, settings
                )
                if destination := row.get("DeadLetterConfig", {}).get("Arn"):
                    region.join(
                        targets_read,
                        source,
                        destination,
                        "failure",
                        f"{qualifier}/delivery-failure",
                        settings,
                    )


def _capture_machines(region):
    read, machines = region.read(
        "stepfunctions", "list_state_machines", "stateMachines"
    )
    return {
        row["stateMachineArn"]: identity
        for row in machines
        if (
            identity := region.resource(
                read, row.get("stateMachineArn"), "stepfunctions", "state-machine"
            )
        )
    }


def _transition(region, read, states, source, target, key, kind="configuration"):
    resolved = states.get(target) if isinstance(target, str) else None
    if resolved:
        region.binding(read, source, resolved, kind, key)
    else:
        region.gap(read, "unresolved-target", source)


def _project_task(region, read, identity, state):
    operation = state.get("Resource")
    if not isinstance(operation, str):
        region.gap(read, "unsupported-configuration", identity)
        return
    fields = state.get("Arguments", state.get("Parameters", {}))
    fields = fields if isinstance(fields, dict) else {}
    target = operation
    if operation.startswith("arn:") and operation.split(":")[2:5] == ["states", "", ""]:
        parameter = {
            "lambda:invoke": "FunctionName",
            "lambda:invoke.waitForTaskToken": "FunctionName",
            "sqs:sendMessage": "QueueUrl",
            "sqs:sendMessage.waitForTaskToken": "QueueUrl",
            "states:startExecution": "StateMachineArn",
            "states:startExecution.sync": "StateMachineArn",
            "states:startExecution.sync:2": "StateMachineArn",
        }.get(operation.split(":::", 1)[-1])
        if parameter is None:
            region.gap(read, "unsupported-configuration", identity)
            return
        target = fields.get(parameter)
        if (
            (isinstance(target, str) and target.startswith("{%"))
            or parameter + ".$" in fields
            or "Qualifier.$" in fields
        ):
            region.gap(read, "dynamic-target", identity)
            return
        if parameter == "QueueUrl" and isinstance(target, str):
            target = region.queues.get(target)
        if parameter == "FunctionName" and (alias := fields.get("Qualifier")):
            if isinstance(alias, str) and alias.startswith("{%"):
                region.gap(read, "dynamic-target", identity)
                return
            target = (
                f"{target}:{alias}"
                if isinstance(alias, str) and _NATIVE_KEY.fullmatch(alias)
                else None
            )
    elif not region._scoped_arn(operation) or operation.split(":")[2] != "lambda":
        region.gap(read, "unsupported-configuration", identity)
        return

    retriers = state.get("Retry", [])
    retriers = retriers if isinstance(retriers, list) else []
    if len(retriers) > 8:
        region.gap(read, "coverage-limit", identity)
    retries = [
        _integer(row.get("MaxAttempts"), default=3)
        for row in islice(retriers, 8)
        if isinstance(row, dict)
    ]
    for index, maximum in enumerate(retries or [None]):
        settings = {"maxAttempts": maximum} if maximum is not None else None
        region.join(read, identity, target, "event", f"task/{index}", settings)


def _capture_workflows(region, machines):
    for arn, machine in machines.items():
        read, records = region.read(
            "stepfunctions", "describe_state_machine", scope=arn, stateMachineArn=arn
        )
        if not records:
            continue
        definition = records[0].get("definition", "")
        if not isinstance(definition, str) or len(definition) > 1048576:
            region.gap(read, "coverage-limit", machine)
            continue
        try:
            workflow = json.loads(definition)
        except (json.JSONDecodeError, RecursionError):
            workflow = {}
        states = workflow.get("States") if isinstance(workflow, dict) else None
        if not isinstance(states, dict) or not states:
            region.gap(read, "unsupported-configuration", machine)
            continue
        if len(states) > _PAGE:
            region.gap(read, "coverage-limit", machine)
        projected = {}
        for name, state in islice(states.items(), _PAGE):
            kind = state.get("Type") if isinstance(state, dict) else None
            if kind not in _WORKFLOW_TYPES:
                region.gap(read, "unsupported-configuration", machine)
                continue
            key = "workflow-state-" + content_digest([arn, name])
            projected[name] = region.resource(
                read, key, "stepfunctions", kind.lower(), derived=True
            )
        _transition(
            region, read, projected, machine, workflow.get("StartAt"), "workflow-start"
        )
        for name, identity in projected.items():
            state = states[name]
            if state["Type"] == "Task":
                _project_task(region, read, identity, state)
            if "Next" in state:
                _transition(region, read, projected, identity, state["Next"], "next")
            if "Default" in state and state["Type"] == "Choice":
                _transition(
                    region,
                    read,
                    projected,
                    identity,
                    state["Default"],
                    "choice/default",
                )
            for field, label, kind in (
                ("Choices", "choice", "configuration"),
                ("Catch", "catch", "failure"),
            ):
                branches = state.get(field, [])
                if not isinstance(branches, list):
                    continue
                if len(branches) > 8:
                    region.gap(read, "coverage-limit", identity)
                for index, branch in enumerate(islice(branches, 8)):
                    if isinstance(branch, dict):
                        _transition(
                            region,
                            read,
                            projected,
                            identity,
                            branch.get("Next"),
                            f"{label}/{index}",
                            kind,
                        )


def capture_event_routes(session, snapshot):
    """Enrich a full-account snapshot using the same authorized AWS session."""
    source = snapshot["source"]
    if source["cloud"] != "aws" or source["mode"] != "full":
        return snapshot
    output = deepcopy(snapshot)
    budget = {"remaining": _REQUEST_BUDGET, "deadline": monotonic() + _TIME_BUDGET}
    output["source"]["services"] = sorted(
        set(output["source"]["services"]) | set(_SERVICES)
    )
    for name in output["source"]["regions"]:
        region = _Region(session, output, name, budget)
        _capture_queues(region)
        functions = _capture_functions(region)
        machines = _capture_machines(region)
        _capture_lambda_routes(region, functions)
        _capture_buses(region)
        _capture_workflows(region, machines)
    output["window"]["endedAt"] = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    validate_snapshot(output)
    return output
