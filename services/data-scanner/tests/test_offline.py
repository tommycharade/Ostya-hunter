"""Also runnable on stdin in the production image without installing pytest."""

import hmac
import io
import json
import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import Mock, patch


def test_cold_start_without_network():
    # A fresh interpreter excludes any domain list already cached by other tests.
    subprocess.run(
        [sys.executable, "-"],
        input=Path(__file__).read_bytes(),
        env={**os.environ, "TLDEXTRACT_CACHE": ""},
        check=True,
    )


def exercise_worker():
    from scanner import __main__ as worker

    region = "eu-west-2"
    account = "123456789012"
    config = dict(
        region=region,
        account=account,
        kind="s3",
        intent="scan",
        profile="uk-english-pilot-v2",
        parser="utf8-ordinal-v2",
        customer="",
        name="example-bucket",
        prefix="approved/",
        mode="full",
        units=1,
        seconds=120,
        bytes=1024,
        locator_key="local-locator",
        role=f"arn:aws:iam::{account}:role/test",
        external="fixture",
    )
    environment = dict(
        AWS_REGION=region,
        ECS_CONTAINER_METADATA_URI_V4="http://metadata.invalid",
        CALLBACK="https://callback.invalid",
        WORKER_KEY="local-signer",
        ATTEMPT="test-attempt",
        RUN="test-run",
    )
    messages = []

    def accept(url, *, data, headers, **kwargs):
        assert url == environment["CALLBACK"] and not kwargs["allow_redirects"]
        signed = headers["Discovery-Time"].encode() + b"." + data
        signature = hmac.digest(environment["WORKER_KEY"].encode(), signed, "sha256")
        assert signature.hex() == headers["Discovery-Signature"]
        assert b"sample@" not in data and b"private.json" not in data
        message = json.loads(data)
        assert message["task"] == "fixture-task"
        messages.append(message)
        response = Mock(status_code=200)
        response.json.return_value = config if message["op"] == "claim" else {}
        return response

    raw = b'{"field":"sample@example.co.uk"}'
    obj = {"Key": "approved/private.json", "ETag": '"local"', "Size": len(raw)}
    sts, s3 = Mock(), Mock()
    sts.assume_role.return_value = {
        "Credentials": dict(
            AccessKeyId="id",
            SecretAccessKey="secret",
            SessionToken="session",
        )
    }
    sts.get_caller_identity.return_value = {"Account": account}
    s3.list_objects_v2.return_value = {"Contents": [obj]}
    s3.head_object.return_value = {"ContentLength": len(raw)}
    s3.get_object.return_value = {"Body": io.BytesIO(raw)}
    with (
        patch.dict(os.environ, environment),
        patch.object(worker.requests, "get") as metadata,
        patch.object(worker.requests.Session, "post", side_effect=accept),
        patch.object(worker.boto3, "client", return_value=sts),
        patch.object(worker.boto3, "Session") as session,
    ):
        metadata.return_value.json.return_value = {"TaskARN": "fixture-task"}
        session.return_value.client.side_effect = lambda name, **kwargs: {
            "sts": sts,
            "s3": s3,
        }[name]
        worker.main()

    assert messages[0]["op"] == "claim"
    assert messages[-1]["op"] == "manifest"
    manifest = messages[-1]["manifest"]
    assert manifest["count"] == 1 and manifest["reason"] == "END"
    (row,) = (msg["unit"] for msg in messages if msg["op"] == "unit")
    assert row["outcome"] == "FULL"
    assert [hit["entity"] for hit in row["hits"]] == ["EMAIL_ADDRESS"]


if __name__ == "__main__":
    with (
        patch("socket.getaddrinfo", side_effect=AssertionError("DNS lookup")) as dns,
        patch(
            "socket.socket.connect", side_effect=AssertionError("network connection")
        ) as connect,
    ):
        exercise_worker()
        dns.assert_not_called()
        connect.assert_not_called()
