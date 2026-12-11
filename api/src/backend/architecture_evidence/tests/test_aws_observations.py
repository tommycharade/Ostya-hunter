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


def sample(client, selected=("function", "queue")):
    return collect_observations(
        Mock(client=Mock(return_value=client)), RECORDS, selected, REGION, START, END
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
        "aws": {"resource_arn": LAMBDA},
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
    assert sample(client)["status"] == "empty"
    client.get_trace_summaries.side_effect = ClientError(
        {"Error": {"Code": "AccessDeniedException"}}, "GetTraceSummaries"
    )
    assert sample(client)["status"] == "denied"
    client.reset_mock()
    assert sample(client, ("queue",))["status"] == "no-supported-anchor"
    client.get_trace_summaries.assert_not_called()
