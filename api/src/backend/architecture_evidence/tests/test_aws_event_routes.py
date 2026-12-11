import json
from contextlib import ExitStack

import boto3
from architecture_evidence.aws_event_routes import capture_event_routes
from architecture_evidence.aws_network import capture_aws_network
from architecture_evidence.contract import content_digest, validate_snapshot
from botocore.stub import Stubber

ACCOUNT = "123456789012"
REGION = "eu-west-2"
QUEUE = f"arn:aws:sqs:{REGION}:{ACCOUNT}:orders"
DLQ = f"arn:aws:sqs:{REGION}:{ACCOUNT}:orders-dead"
QUEUE_URL = f"https://sqs.{REGION}.amazonaws.com/{ACCOUNT}/orders"
DLQ_URL = f"https://sqs.{REGION}.amazonaws.com/{ACCOUNT}/orders-dead"
FUNCTION = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:process-order"
ROLE = f"arn:aws:iam::{ACCOUNT}:role/process-order"
SECURITY_GROUP = "sg-00000000000000001"
BUS = f"arn:aws:events:{REGION}:{ACCOUNT}:event-bus/default"
MACHINE = f"arn:aws:states:{REGION}:{ACCOUNT}:stateMachine:orders"


class FixtureSession:
    def __init__(self, contexts):
        session = boto3.Session(
            aws_access_key_id="test-key",
            aws_secret_access_key="test-secret",
            region_name=REGION,
        )
        self.clients = {}
        self.stubbers = {}
        for service in ("ec2", "events", "sqs", "lambda", "stepfunctions"):
            client = session.client(service)
            self.clients[service] = client
            self.stubbers[service] = contexts.enter_context(Stubber(client))

    def client(self, service, *, region_name, config):
        assert region_name == REGION
        assert config.connect_timeout == 3
        return self.clients[service]


def empty_snapshot():
    snapshot = capture_aws_network(
        None,
        "11111111-1111-1111-1111-111111111111",
        "22222222-2222-2222-2222-222222222222",
        ACCOUNT,
        [],
    )
    snapshot["source"]["regions"] = [REGION]
    return snapshot


def test_scoped_evidence_does_not_expand_to_account_wide_event_reads():
    snapshot = empty_snapshot()
    snapshot["source"]["mode"] = "scoped"
    assert capture_event_routes(None, snapshot) is snapshot


def test_event_routes_preserve_parallel_targets_and_distinct_failure_paths():
    with ExitStack() as contexts:
        session = FixtureSession(contexts)
        queues = session.stubbers["sqs"]
        queues.add_response("list_queues", {"QueueUrls": [QUEUE_URL, DLQ_URL]})
        queues.add_response(
            "get_queue_attributes",
            {
                "Attributes": {
                    "QueueArn": QUEUE,
                    "RedrivePolicy": json.dumps(
                        {
                            "deadLetterTargetArn": DLQ,
                            "maxReceiveCount": "5",
                        }
                    ),
                }
            },
            {"QueueUrl": QUEUE_URL, "AttributeNames": ["QueueArn", "RedrivePolicy"]},
        )
        queues.add_response(
            "get_queue_attributes",
            {"Attributes": {"QueueArn": DLQ}},
            {"QueueUrl": DLQ_URL, "AttributeNames": ["QueueArn", "RedrivePolicy"]},
        )
        functions = session.stubbers["lambda"]
        functions.add_response(
            "list_functions",
            {
                "Functions": [
                    {
                        "FunctionArn": FUNCTION,
                        "Role": ROLE,
                        "TracingConfig": {"Mode": "PassThrough"},
                        "VpcConfig": {"SecurityGroupIds": [SECURITY_GROUP]},
                    }
                ]
            },
        )
        session.stubbers["ec2"].add_response(
            "describe_security_groups",
            {"SecurityGroups": [{"GroupId": SECURITY_GROUP, "OwnerId": ACCOUNT}]},
            {"GroupIds": [SECURITY_GROUP]},
        )
        functions.add_response(
            "list_event_source_mappings",
            {
                "EventSourceMappings": [
                    {
                        "UUID": "mapping-one",
                        "EventSourceArn": QUEUE,
                        "FunctionArn": FUNCTION,
                        "State": "Enabled",
                    },
                    {
                        "UUID": "mapping-two",
                        "EventSourceArn": QUEUE,
                        "FunctionArn": FUNCTION,
                        "State": "Disabled",
                    },
                ]
            },
        )
        functions.add_response(
            "list_function_event_invoke_configs",
            {
                "FunctionEventInvokeConfigs": [
                    {
                        "FunctionArn": FUNCTION + ":live",
                        "MaximumRetryAttempts": 2,
                        "DestinationConfig": {"OnFailure": {"Destination": DLQ}},
                    },
                ]
            },
            {"FunctionName": FUNCTION, "MaxItems": 30},
        )
        workflows = session.stubbers["stepfunctions"]
        workflows.add_response("list_state_machines", {"stateMachines": []})
        events = session.stubbers["events"]
        events.add_response(
            "list_event_buses", {"EventBuses": [{"Name": "default", "Arn": BUS}]}
        )
        events.add_response(
            "list_rules",
            {
                "Rules": [
                    {
                        "Name": "orders",
                        "State": "ENABLED",
                        "EventPattern": '{"private":"discard-me"}',
                    },
                ]
            },
            {"EventBusName": "default", "Limit": 30},
        )
        events.add_response(
            "list_targets_by_rule",
            {
                "Targets": [
                    {"Id": "primary", "Arn": FUNCTION, "Input": "discard-me"},
                    {"Id": "secondary", "Arn": FUNCTION},
                    {"Id": "missing", "Arn": FUNCTION + "-uncollected"},
                ]
            },
            {"EventBusName": "default", "Rule": "orders", "Limit": 30},
        )
        result = capture_event_routes(session, empty_snapshot())
        for stubber in session.stubbers.values():
            stubber.assert_no_pending_responses()

    validate_snapshot(result)
    function = next(
        node for node in result["resources"] if node["nativeId"] == FUNCTION
    )
    assert function["tracingMode"] == "pass-through"
    list_functions = next(
        read["id"]
        for read in result["coverage"]
        if read["operation"] == "ListFunctions"
    )
    tracing_digest = content_digest([function["id"], "tracingMode", "pass-through"])
    assert any(
        fact["id"] in function["evidence"]
        and fact["readId"] == list_functions
        and fact["digest"] == tracing_digest
        for fact in result["evidence"]
    )
    edges = {edge["qualifier"]: edge for edge in result["relationships"]}
    assert edges["mapping/mapping-one"]["kind"] == "event"
    assert edges["mapping/mapping-two"]["settings"]["state"] == "disabled"
    assert edges["sqs-redrive"]["settings"]["maxReceiveCount"] == 5
    assert edges["lambda-async-failure/live"]["settings"]["maxAttempts"] == 2
    assert edges["rule/orders/primary"]["id"] != edges["rule/orders/secondary"]["id"]
    assert edges["execution-role"]["kind"] == "configuration"
    assert edges["attached-security-group"]["kind"] == "configuration"
    assert any(
        node["nativeId"] == ROLE and node["region"] == "global"
        for node in result["resources"]
    )
    assert {gap["reason"] for gap in result["gaps"]} == {
        "unresolved-target",
        "upstream-unverified",
    }
    assert "discard-me" not in json.dumps(result)


def test_workflow_projects_supported_branches_and_read_denials():
    with ExitStack() as contexts:
        session = FixtureSession(contexts)
        session.stubbers["sqs"].add_client_error("list_queues", "AccessDenied")
        session.stubbers["events"].add_response("list_event_buses", {"EventBuses": []})
        functions = session.stubbers["lambda"]
        functions.add_response(
            "list_functions", {"Functions": [{"FunctionArn": FUNCTION}]}
        )
        functions.add_response(
            "list_event_source_mappings", {"EventSourceMappings": []}
        )
        functions.add_response(
            "list_function_event_invoke_configs", {"FunctionEventInvokeConfigs": []}
        )
        workflows = session.stubbers["stepfunctions"]
        workflows.add_response(
            "list_state_machines",
            {
                "stateMachines": [
                    {
                        "stateMachineArn": MACHINE,
                        "name": "orders",
                        "type": "STANDARD",
                        "creationDate": 1.0,
                    }
                ]
            },
        )
        workflows.add_response(
            "describe_state_machine",
            {
                "stateMachineArn": MACHINE,
                "name": "orders",
                "definition": json.dumps(
                    {
                        "StartAt": "Choose",
                        "States": {
                            "Choose": {
                                "Type": "Choice",
                                "Choices": [
                                    {"Next": "Process", "Variable": "$.discard-me"}
                                ],
                                "Default": "Dynamic",
                            },
                            "Process": {
                                "Type": "Task",
                                "Resource": "arn:aws:states:::lambda:invoke",
                                "Parameters": {
                                    "FunctionName": FUNCTION,
                                    "Payload": "discard-me",
                                },
                                "Retry": [{"MaxAttempts": 4}],
                                "Catch": [
                                    {"Next": "Fail", "ErrorEquals": ["discard-me"]}
                                ],
                                "End": True,
                            },
                            "Dynamic": {
                                "Type": "Task",
                                "Resource": "arn:aws:states:::lambda:invoke",
                                "Parameters": {"FunctionName.$": "$.discard-me"},
                                "End": True,
                            },
                            "Fail": {"Type": "Fail", "Cause": "discard-me"},
                        },
                    }
                ),
                "roleArn": f"arn:aws:iam::{ACCOUNT}:role/discard-me",
                "type": "STANDARD",
                "creationDate": 1.0,
            },
            {"stateMachineArn": MACHINE},
        )
        result = capture_event_routes(session, empty_snapshot())
        for stubber in session.stubbers.values():
            stubber.assert_no_pending_responses()

    validate_snapshot(result)
    reads = {read["operation"]: read["status"] for read in result["coverage"]}
    assert reads["ListQueues"] == "denied"
    assert reads["ListEventBuses"] == "empty"
    edges = {edge["qualifier"]: edge for edge in result["relationships"]}
    assert {"workflow-start", "choice/0", "choice/default", "catch/0", "task/0"} <= set(
        edges
    )
    assert edges["catch/0"]["kind"] == "failure"
    assert edges["task/0"]["settings"]["maxAttempts"] == 4
    assert any(gap["reason"] == "dynamic-target" for gap in result["gaps"])
    assert "discard-me" not in json.dumps(result)
