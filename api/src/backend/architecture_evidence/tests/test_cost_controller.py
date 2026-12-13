import json
from datetime import UTC, datetime, timedelta
from unittest.mock import Mock

import pytest
from architecture_evidence import cost_transport
from architecture_evidence.cost_explorer import CostError

# The shared test harness provisions a user for every suite.
pytestmark = pytest.mark.django_db


@pytest.fixture
def session_file(tmp_path, monkeypatch):
    path = tmp_path / "session"
    role = "arn:aws:iam::123456789012:role/ostya-hunter/test"
    monkeypatch.setenv("OSTYA_COST_CONTROLLER_ROLE_ARN", role)
    monkeypatch.setenv("OSTYA_COST_CONTROLLER_SESSION_FILE", str(path))
    monkeypatch.delenv("OSTYA_COST_CONTROLLER_EXTERNAL_ID", raising=False)
    monkeypatch.setattr(
        cost_transport.boto3,
        "client",
        Mock(side_effect=AssertionError("unexpected default credentials")),
    )
    return path, {
        "RoleArn": role,
        "Expiration": (datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
        "AccessKeyId": "synthetic",
        "SecretAccessKey": "test",
        "SessionToken": "token",
    }


def test_read_only_mount_picks_up_controller_rotation(session_file, monkeypatch):
    path, payload = session_file
    make = Mock()
    monkeypatch.setattr(cost_transport.boto3, "Session", make)
    for token in ["first", "second"]:
        payload["SessionToken"] = token
        path.write_text(json.dumps(payload))
        assert cost_transport._controller() == make.return_value
        make.assert_called_with(
            aws_access_key_id="synthetic",
            aws_secret_access_key="test",
            aws_session_token=token,
        )


@pytest.mark.parametrize(
    "case", ["missing", "malformed", "wrong", "expired", "ambiguous", "empty"]
)
def test_invalid_session_never_uses_scan_credentials(case, session_file, monkeypatch):
    path, payload = session_file
    if case == "wrong":
        payload["RoleArn"] += "-wrong"
    elif case == "expired":
        payload["Expiration"] = datetime.now(UTC).isoformat()
    elif case == "empty":
        payload["SecretAccessKey"] = ""
    elif case == "ambiguous":
        monkeypatch.setenv("OSTYA_COST_CONTROLLER_EXTERNAL_ID", "a" * 64)
    if case != "missing":
        path.write_text("invalid" if case == "malformed" else json.dumps(payload))
    with pytest.raises(CostError):
        cost_transport._controller()
