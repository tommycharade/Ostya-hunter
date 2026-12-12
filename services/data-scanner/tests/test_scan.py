import io
import json
from unittest.mock import Mock

import pytest
from botocore.exceptions import ClientError
from scanner.detector import Detector
from scanner.scan import inspect, scan


@pytest.fixture(scope="module")
def detector():
    return Detector("ACCT")


@pytest.mark.parametrize(
    "fmt,content",
    [
        ("csv", 'name,email\r\n"multi\nline",demo@example.net'),
        ("jsonl", '{"profile":{"email":"demo@example.net"}}\n{"other":102}'),
        ("json", '[{"profile":{"email":"demo@example.net"}}]'),
        ("text", "x " * 2046 + "demo@example.net"),
    ],
)
def test_one_occurrence_across_segments(detector, fmt, content):
    result = inspect(content.encode(), fmt, detector)
    assert [h["entity"] for h in result["hits"]] == ["EMAIL_ADDRESS"]
    assert "demo" not in json.dumps(result)
    assert result["hits"][0]["position"]


@pytest.mark.parametrize(
    "fmt,raw",
    [
        ("json", b'{"invalid":'),
        ("csv", b'key,val\n"unfinished,1'),
        ("json", b'{"a":2,"a":3}'),
        ("text", b"PK\x03\x04zip"),
        ("text", b"\xff"),
    ],
)
def test_bad_input_is_not_a_negative(detector, fmt, raw):
    assert inspect(raw, fmt, detector)["outcome"] != "FULL"


def spec(**kw):
    return dict(
        account="123456789012",
        kind="s3",
        name="fixture-bucket",
        prefix="ok/",
        units=10,
        bytes=1024,
        start=100,
        end=200,
        mode="full",
        **kw,
    )


def test_empty_page_then_duplicate_event(detector):
    api = Mock()
    event = {
        "eventId": "one",
        "timestamp": 100,
        "ingestionTime": 120,
        "logStreamName": "stream",
        "message": "ACCT-123456",
    }
    api.filter_log_events.side_effect = [
        {"events": [], "nextToken": "two"},
        {"events": [event, event]},
    ]
    records = []
    reason = scan(
        api, dict(spec(), kind="logs"), detector, records.append, lambda: None
    )
    assert reason == "END" and len(records) == 1
    assert records[0]["hits"][0]["entity"] == "CUSTOMER_ID"
    assert api.filter_log_events.call_args.kwargs["endTime"] == 199
    assert not api.filter_log_events.call_args.kwargs.get("unmask")


def test_s3_version_and_conditional_reads(detector):
    api = Mock()
    api.list_objects_v2.return_value = {
        "Contents": [
            {"Key": "ok/" + name, "Size": 3, "ETag": '"e"'}
            for name in ("a.txt", "b.txt", "c.pdf", "d.txt")
        ]
    }
    api.head_object.side_effect = [
        {"ContentLength": 3, "VersionId": "one"},
        {"ContentLength": 3},
        ClientError({"Error": {"Code": "PreconditionFailed"}}, "HeadObject"),
    ]
    api.get_object.side_effect = [
        {"Body": io.BytesIO(b"abc"), "VersionId": "one"},
        ClientError({"Error": {"Code": "AccessDenied"}}, "GetObject"),
    ]
    records = []
    assert scan(api, spec(), detector, records.append, lambda: None) == "END"
    assert api.get_object.call_args_list[0].kwargs["VersionId"] == "one"
    assert api.get_object.call_args_list[1].kwargs["IfMatch"] == '"e"'
    assert [r["outcome"] for r in records] == [
        "FULL",
        "DENIED",
        "UNSUPPORTED",
        "SOURCE_CHANGED",
    ]
    assert "a.txt" not in json.dumps(records)


def test_no_reads_after_revocation(detector):
    api = Mock()
    api.list_objects_v2.return_value = {
        "Contents": [{"Key": "ok/test.txt", "Size": 3, "ETag": '"v"'}]
    }
    check = Mock(side_effect=[None, RuntimeError("cancelled")])
    with pytest.raises(RuntimeError):
        scan(api, spec(), detector, Mock(), check)
    api.get_object.assert_not_called()
    api.head_object.assert_not_called()


def test_object_budget_and_out_of_scope(detector):
    api = Mock()
    api.list_objects_v2.return_value = {
        "Contents": [{"Key": "ok/large.txt", "Size": 2048, "ETag": '"v"'}]
    }
    api.head_object.return_value = {"ContentLength": 2048}
    rows = []
    assert scan(api, spec(), detector, rows.append, lambda: None) == "BYTE_LIMIT"
    assert rows[0]["outcome"] == "BYTE_LIMIT"
    api.list_objects_v2.return_value = {
        "Contents": [{"Key": "different/a.txt", "Size": 1, "ETag": '"v"'}]
    }
    assert scan(api, spec(), detector, rows.append, lambda: None) == "OUTSIDE_SCOPE"
    api.get_object.assert_not_called()


def test_log_token_loop_and_boundary(detector):
    api = Mock()
    event = {
        "eventId": "one",
        "timestamp": 200,
        "logStreamName": "test",
        "message": "ACCT-123456",
    }
    api.filter_log_events.return_value = {"events": [event], "nextToken": "loop"}
    rows = []
    assert (
        scan(api, dict(spec(), kind="logs"), detector, rows.append, lambda: None)
        == "ENUMERATION_ERROR"
    )
    assert len(rows) == 1 and rows[0]["outcome"] == "OUTSIDE_WINDOW"
    assert not rows[0]["hits"]


def test_pinned_version_unsupported_and_sample(detector):
    api = Mock()
    api.head_object.return_value = {"ContentLength": 3, "VersionId": "v1"}
    api.get_object.return_value = {"Body": io.BytesIO(b"abc"), "VersionId": "v1"}
    rows = []
    s = dict(spec(), prefix="ok/test.txt", version="v1")
    assert scan(api, s, detector, rows.append, lambda: None) == "END"
    assert api.get_object.call_args.kwargs["VersionId"] == "v1"
    assert rows[0]["outcome"] == "FULL"
    api.list_objects_v2.assert_not_called()


def test_slow_attestation_and_rejected_claim(monkeypatch):
    from scanner.__main__ import Channel

    monkeypatch.setenv("RUN", "run")
    monkeypatch.setenv("ATTEMPT", "attempt")
    sleep = Mock()
    monkeypatch.setattr("scanner.__main__.time.sleep", sleep)
    channel = Channel.__new__(Channel)
    channel.url = "https://callback.invalid"
    channel.key = b"fixture"
    channel.task = "task"
    channel.client = Mock()
    channel.client.post.side_effect = [Mock(status_code=503)] * 5 + [
        Mock(status_code=200),
        Mock(status_code=403),
    ]
    channel.send("claim")
    assert sum(c.args[0] for c in sleep.call_args_list) >= 15
    with pytest.raises(RuntimeError):
        channel.send("claim")
    assert channel.client.post.call_count == 7


def test_api_outage_replays_identical_signed_body_without_redirects(monkeypatch):
    import requests
    from scanner.__main__ import Channel

    monkeypatch.setenv("RUN", "run")
    monkeypatch.setenv("ATTEMPT", "attempt")
    monkeypatch.setattr("scanner.__main__.time.sleep", Mock())
    channel = Channel.__new__(Channel)
    channel.url = "https://callback.invalid"
    channel.key = b"fixture"
    channel.task = "task"
    channel.client = Mock()
    channel.client.post.side_effect = [
        requests.Timeout(),
        Mock(status_code=502),
        Mock(status_code=200),
    ]
    channel.send("unit", unit={"locator": "a" * 64})
    calls = channel.client.post.call_args_list
    assert len(calls) == 3 and len({call.kwargs["data"] for call in calls}) == 1
    assert all(not call.kwargs["allow_redirects"] for call in calls)
