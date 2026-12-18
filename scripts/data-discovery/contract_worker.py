"""Network-free scanner harness. Substitute AWS and transport, preserve signed bytes."""

import os
import time
import io
import json
from pathlib import Path
from unittest.mock import Mock, patch
from botocore.exceptions import ClientError
from scanner import __main__ as worker


def take(path):
    path = Path("/wire") / path
    deadline = time.monotonic() + 330
    while not path.exists():
        assert time.monotonic() < deadline, "Controller timeout"
        time.sleep(0.04)
    data = json.loads(path.read_bytes())
    path.unlink()
    return data


def run():
    job = take("job")
    sts, service = Mock(), Mock()
    raw = b"fixture-email@example.co.uk EMP-12345678 EMP-123"

    def post(url, *, data, headers, **kwargs):
        assert not kwargs["allow_redirects"]
        temp = Path("/wire/request.tmp")
        temp.write_text(
            json.dumps(
                dict(
                    url=url,
                    route=headers["Discovery-Route"],
                    time=headers["Discovery-Time"],
                    signature=headers["Discovery-Signature"],
                    data=data.decode(),
                )
            )
        )
        temp.rename("/wire/request")
        reply = take("response")
        assert reply["status"] == 200
        if json.loads(data)["op"] == "claim":
            config = reply["data"]
            name = "discovery-" + job["ATTEMPT"]

            def assume(**kwargs):
                assert (
                    kwargs["RoleArn"] == config["role"]
                    and kwargs["RoleSessionName"] == name
                )
                if kwargs.get("ExternalId") != config["external"]:
                    raise ClientError({"Error": {"Code": "AccessDenied"}}, "AssumeRole")
                return dict(
                    Credentials=dict(
                        AccessKeyId="fake", SecretAccessKey="fake", SessionToken="fake"
                    )
                )

            sts.assume_role.side_effect = assume
            sts.get_caller_identity.return_value = dict(
                Account=config["account"],
                Arn="arn:aws:sts::"
                + config["account"]
                + ":assumed-role/"
                + config["role"].split("/")[-1]
                + "/"
                + name,
            )
            if config["kind"] == "s3":
                service.list_objects_v2.return_value = {
                    "Contents": [
                        dict(Key="approved/private.txt", ETag='"test"', Size=len(raw))
                    ]
                }
                service.head_object.return_value = dict(
                    ContentLength=len(raw), ServerSideEncryption="aws:kms"
                )

                def fetch(**kwargs):
                    assert kwargs["ExpectedBucketOwner"] == config["account"]
                    if config["intent"] == "validate":
                        assert kwargs.get("Range") == "bytes=0-0"
                        return dict(Body=io.BytesIO(raw[:1]), ContentLength=1)
                    return dict(Body=io.BytesIO(raw), ContentLength=len(raw))

                service.get_object.side_effect = fetch
            else:
                service.filter_log_events.return_value = {
                    "events": [
                        dict(
                            timestamp=config["start"] + 100,
                            message=raw.decode(),
                            eventId="fake",
                            logStreamName="fixture",
                        )
                    ]
                }
        r = Mock(status_code=200)
        r.json.return_value = reply["data"]
        return r

    with (
        patch.dict(
            os.environ,
            {**job, "ECS_CONTAINER_METADATA_URI_V4": "http://metadata.invalid"},
        ),
        patch.object(worker.requests, "get") as meta,
        patch.object(worker.requests.Session, "post", side_effect=post),
        patch.object(worker.boto3, "client", return_value=sts),
        patch.object(worker.boto3, "Session") as session,
    ):
        meta.return_value.json.return_value = {"TaskARN": job["TASK"]}
        session.return_value.client.side_effect = lambda service_name, **kw: (
            sts if service_name == "sts" else service
        )
        worker.main()
        print("Completed signed worker exchange", flush=True)


if __name__ == "__main__":
    try:
        for _ in range(4):
            run()
    except Exception:
        Path("/wire/failed").touch()
        raise
