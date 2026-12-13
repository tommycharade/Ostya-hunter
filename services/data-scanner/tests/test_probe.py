"""Managed preflight is a separate one-item consent, with no data in the report."""

from io import BytesIO
from unittest.mock import Mock

import pytest
from botocore.exceptions import ClientError
from scanner.__main__ import preflight, verify_trust, expected_identity

SOURCE = dict(
    kind="s3",
    name="fixture",
    prefix="approved/",
    units=1,
    account="222222222222",
    managed=True,
    role="arn:aws:iam::222222222222:role/Fixture",
    external="x" * 32,
)


def test_managed_trust_requires_both_denials():
    sts = Mock()
    deny = ClientError({"Error": {"Code": "AccessDenied"}}, "AssumeRole")
    sts.assume_role.side_effect = [deny, deny]
    check = Mock()
    assert verify_trust(sts, SOURCE, "fixture", check)
    assert check.call_count == 2
    first, second = sts.assume_role.call_args_list
    assert "ExternalId" not in first.kwargs
    assert second.kwargs["ExternalId"] != SOURCE["external"]
    sts.assume_role.side_effect = [deny, {}]
    assert not verify_trust(sts, SOURCE, "fixture", check)
    sts.assume_role.side_effect = ClientError(
        {"Error": {"Code": "Throttling"}}, "AssumeRole"
    )
    with pytest.raises(ClientError):
        verify_trust(sts, SOURCE, "fixture", check)


def test_exact_session():
    identity = dict(
        Account=SOURCE["account"],
        Arn="arn:aws:sts::222222222222:assumed-role/Fixture/test",
    )
    assert expected_identity(identity, SOURCE, "test")
    assert not expected_identity(identity, SOURCE, "other")
    assert not expected_identity(dict(identity, Account="333333333333"), SOURCE, "test")
    assert not expected_identity(
        dict(identity, Arn=identity["Arn"].replace("Fixture", "Other")), SOURCE, "test"
    )


@pytest.mark.parametrize("size,reason", [(0, "ZERO_LENGTH"), (4, "ACCESS_OK")])
def test_bound_version(size, reason):
    api = Mock()
    api.head_object.return_value = dict(
        ContentLength=size, ServerSideEncryption="aws:kms"
    )
    body = BytesIO(b"x")
    api.get_object.return_value = {"Body": body, "ContentLength": 1}
    checks = {}
    assert preflight(api, dict(SOURCE, version="v1"), Mock(), checks) == reason
    api.list_objects_v2.assert_not_called()
    if size:
        assert body.closed and checks["decrypt"] == "PASS"
        api.get_object.assert_called_once_with(
            Bucket="fixture",
            ExpectedBucketOwner=SOURCE["account"],
            Key="approved/",
            VersionId="v1",
            Range="bytes=0-0",
        )
    else:
        assert checks["decrypt"] == "UNKNOWN"
        api.get_object.assert_not_called()


def test_one_log_request_no_unmask():
    api = Mock()
    source = dict(SOURCE, kind="logs", start=100, end=200)
    for events, token, result in [
        ([], {}, "EMPTY"),
        ([], {"nextToken": "more"}, "INCONCLUSIVE"),
        ([{"message": "***", "timestamp": 150}], {}, "ACCESS_OK"),
        ([{"message": "***", "timestamp": 200}], {}, "OUTSIDE_SCOPE"),
    ]:
        api.reset_mock()
        api.filter_log_events.return_value = dict(events=events, **token)
        checks = {}
        assert preflight(api, source, Mock(), checks) == result
        api.filter_log_events.assert_called_once_with(
            logGroupName="fixture", startTime=100, endTime=199, limit=1
        )
        assert "***" not in str(checks)
