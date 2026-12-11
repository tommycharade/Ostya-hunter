import json
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock

from architecture_evidence.aws_observations import collect_observations
from botocore.exceptions import ClientError

REGION = "eu-west-2"
ACCOUNT = "000000000000"
LAMBDA = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:fixture-orders"
QUEUE = f"arn:aws:sqs:{REGION}:{ACCOUNT}:fixture-orders"
OTHER = f"arn:aws:sqs:{REGION}:111111111111:fixture-orders"
TRACE = "1-00000000-000000000000000000000000"
START = datetime(2026, 12, 11, tzinfo=UTC)
END = START + timedelta(minutes=15)
RECORDS = {
    "source": {"accountId": ACCOUNT},
    "resources": [
        {
            "id": "function",
            "region": REGION,
            "service": "lambda",
            "kind": "function",
            "nativeId": LAMBDA,
        },
        {
            "id": "queue",
            "region": REGION,
            "service": "sqs",
            "kind": "queue",
            "nativeId": QUEUE,
        },
    ],
}


def sample(client, selected=("function", "queue"), snapshot=RECORDS):
    return collect_observations(
        Mock(client=Mock(return_value=client)), snapshot, selected, REGION, START, END
    )


def test_xray_resolves_parent_child_spans_and_omits_raw_application_data():
    client = Mock()
    moment = START.timestamp() + 1
    aws = {
        "resource_arn": QUEUE,
        "operation": "SendMessage",
        "credential": "fixture-body-secret",
    }
    child = {
        "id": "2222222222222222",
        "start_time": moment + 1,
        "end_time": moment + 1.2,
        "aws": aws,
    }
    foreign = {
        **child,
        "id": "3333333333333333",
        "aws": {
            **aws,
            "resource_arn": OTHER,
            "queue_url": f"https://sqs.{REGION}.amazonaws.com/{ACCOUNT}/fixture-orders",
        },
    }
    root = {
        "id": "1111111111111111",
        "start_time": moment,
        "end_time": moment + 4,
        "origin": "AWS::Lambda::Function",
        "aws": {"function_arn": LAMBDA + ":live", "account_id": ACCOUNT},
        "http": {"body": "fixture-body-secret"},
        "subsegments": [child, foreign],
    }
    client.get_trace_summaries.return_value = {"TraceSummaries": [{"Id": TRACE}]}
    client.batch_get_traces.return_value = {
        "Traces": [{"Id": TRACE, "Segments": [{"Document": json.dumps(root)}]}]
    }
    report = sample(client)
    assert (
        report["status"] == "observed"
        and report["samples"] == 1
        and report["unresolved"] == 1
    )
    assert report["matchedResources"] == ["function", "queue"]
    assert len(report["sequences"][0]) == 1
    call = report["sequences"][0][0]
    assert (call["from"], call["to"], call["durationMs"], call["action"]) == (
        "function",
        "queue",
        200,
        "SendMessage",
    )
    assert all(
        value not in str(report)
        for value in ("fixture-body-secret", TRACE, aws["resource_arn"], foreign["id"])
    )
    assert (
        client.get_trace_summaries.call_args.kwargs["FilterExpression"]
        == 'service("fixture-orders")'
    )


def test_xray_reports_empty_denied_and_unconfigured_separately():
    client = Mock()
    client.get_trace_summaries.return_value = {}
    empty = sample(client)
    assert empty["status"] == "empty"
    assert empty["anchor"] == {"resourceId": "function", "tracingMode": "unknown"}
    client.get_trace_summaries.side_effect = ClientError(
        {"Error": {"Code": "AccessDeniedException"}}, "GetTraceSummaries"
    )
    denied = sample(client)
    assert denied["status"] == "denied"
    assert denied["anchor"] == empty["anchor"]
    client.reset_mock()
    no_anchor = sample(client, ("queue",))
    assert no_anchor["status"] == "no-supported-anchor"
    assert "anchor" not in no_anchor
    client.get_trace_summaries.assert_not_called()


def test_xray_preserves_pass_through_when_the_sample_is_empty():
    snapshot = {
        **RECORDS,
        "resources": [
            {**RECORDS["resources"][0], "tracingMode": "pass-through"},
            RECORDS["resources"][1],
        ],
    }
    client = Mock()
    client.get_trace_summaries.return_value = {}
    report = collect_observations(
        Mock(client=Mock(return_value=client)),
        snapshot,
        ("function", "queue"),
        REGION,
        START,
        END,
    )
    assert report["status"] == "empty"
    assert report["anchor"] == {"resourceId": "function", "tracingMode": "pass-through"}
    client.get_trace_summaries.assert_called_once()


def test_xray_prefers_a_selected_anchor_with_active_tracing():
    snapshot = {
        **RECORDS,
        "resources": [
            {**RECORDS["resources"][0], "tracingMode": "pass-through"},
            {
                **RECORDS["resources"][0],
                "id": "traced-function",
                "nativeId": LAMBDA.replace("fixture-orders", "traced-orders"),
                "tracingMode": "active",
            },
        ],
    }
    client = Mock()
    client.get_trace_summaries.return_value = {}
    report = collect_observations(
        Mock(client=Mock(return_value=client)),
        snapshot,
        ("function", "traced-function"),
        REGION,
        START,
        END,
    )
    assert report["anchor"] == {
        "resourceId": "traced-function",
        "tracingMode": "active",
    }
    assert (
        client.get_trace_summaries.call_args.kwargs["FilterExpression"]
        == 'service("traced-orders")'
    )


def test_xray_reports_distinct_lambda_participants_without_inventing_a_call():
    other = {
        **RECORDS["resources"][0],
        "id": "other-function",
        "nativeId": LAMBDA + "-other",
    }
    snapshot = {**RECORDS, "resources": [*RECORDS["resources"], other]}
    moment = START.timestamp() + 1
    segments = [
        {
            "id": identity,
            "origin": "AWS::Lambda::Function",
            "start_time": moment,
            "end_time": moment + 1,
            "aws": {"function_arn": arn, "account_id": ACCOUNT},
        }
        for identity, arn in [
            ("1111111111111111", LAMBDA),
            ("2222222222222222", other["nativeId"]),
        ]
    ]
    client = Mock()
    client.get_trace_summaries.return_value = {"TraceSummaries": [{"Id": TRACE}]}
    client.batch_get_traces.return_value = {
        "Traces": [
            {
                "Id": TRACE,
                "Segments": [{"Document": json.dumps(row)} for row in segments],
            }
        ]
    }

    report = sample(client, ("function", "other-function"), snapshot)

    assert report["status"] == "unresolved"
    assert report["matchedResources"] == ["function", "other-function"]
    assert report["sequences"] == []


def test_xray_keeps_foreign_lambda_function_arn_authoritative():
    moment = START.timestamp() + 1
    span = {
        "id": "1111111111111111",
        "origin": "AWS::Lambda::Function",
        "start_time": moment,
        "end_time": moment + 1,
        "aws": {
            "function_arn": LAMBDA.replace(ACCOUNT, "111111111111"),
            "function_name": "fixture-orders",
        },
    }
    client = Mock()
    client.get_trace_summaries.return_value = {"TraceSummaries": [{"Id": TRACE}]}
    client.batch_get_traces.return_value = {
        "Traces": [{"Id": TRACE, "Segments": [{"Document": json.dumps(span)}]}]
    }

    report = sample(client)

    assert report["status"] == "unresolved"
    assert report["matchedResources"] == []
    assert report["sequences"] == []
