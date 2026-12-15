import json
from unittest.mock import MagicMock, patch

import pytest
from scanner.supabase import inspect_rows, read_table, process, connect
from scanner.detector import Detector


@pytest.fixture(scope="module")
def detector():
    return Detector()


def test_metadata_only_and_per_column_counts(detector):
    rows = [("Test@example.net SW1A 1AA", None), ("Nothing to see", "abc@example.org")]
    report = inspect_rows(rows, ["note", "email"], detector, 10, 10000)
    assert report["selected"] == 2
    assert report["reason"] == "END"
    assert report["columns"]["note"] == {
        "inspected": 2,
        "matched": 1,
        "matches": {"EMAIL_ADDRESS": 1, "UK_POSTCODE": 1},
    }
    assert report["columns"]["email"]["inspected"] == 1
    assert "example." not in json.dumps(report)


def test_limits_and_oversize_do_not_claim_full_coverage(detector):
    assert (
        inspect_rows([("one",), ("two",)], ["note"], detector, 1, 1024)["reason"]
        == "UNIT_LIMIT"
    )
    assert (
        inspect_rows([("too long",)], ["note"], detector, 1, 1)["reason"]
        == "BYTE_LIMIT"
    )
    assert (
        inspect_rows([(None,)], ["note"], detector, 1, 100)["columns"]["note"][
            "inspected"
        ]
        == 0
    )


@pytest.mark.parametrize("role", [(True, False), (False, True), None])
def test_rejects_unrestricted_readers_before_selecting_content(role):
    conn = MagicMock()
    conn.execute.return_value.fetchone.return_value = role
    with pytest.raises(ValueError, match="dedicated reader"):
        read_table(conn, {}, {"intent": "validate"}, None)
    assert conn.read_only is True
    conn.cursor.assert_not_called()


def test_probe_names_only_approved_columns_and_reads_no_rows():
    conn = MagicMock()
    conn.execute.return_value.fetchone.return_value = (False, False)
    cursor = conn.cursor.return_value.__enter__.return_value
    target = {"schema": "shop", "table": "orders", "columns": ["note", "email"]}
    assert read_table(conn, target, {"intent": "validate"}, None) == {
        "reason": "ACCESS_OK"
    }
    query, params = cursor.execute.call_args.args
    assert params == (0,)
    assert query.as_string() == (
        'SELECT left("note"::text, 65537), left("email"::text, 65537) FROM "shop"."orders" LIMIT %s'
    )
    assert conn.read_only is True


def test_scanner_never_sends_exception_text_or_database_credentials(tmp_path):
    cfg = {
        "binding": "d3000335-8796-49c2-b04c-302edf3af8a5",
        "worker_key": "a" * 32,
        "api": "https://hunter.example.org/api/v1",
        "project": "abcdefghijklmnopqrst",
        "schema": "shop",
        "table": "orders",
        "columns": ["note"],
        "reader": "hunter_reader",
        "password_file": str(tmp_path / "password"),
        "ca_file": str(tmp_path / "ca.crt"),
    }
    (tmp_path / "password").write_text("fixture-only")
    with (
        patch("scanner.supabase.requests.post") as post,
        patch(
            "scanner.supabase.psycopg.connect", side_effect=ValueError("private-detail")
        ) as db,
    ):
        post.return_value.status_code = 200
        post.return_value.json.side_effect = [
            {"attempt": "attempt", "run": "run", "intent": "validate"},
            {},
        ]
        process(cfg, None)
        assert db.call_args.kwargs["sslmode"] == "verify-full"
        assert db.call_args.kwargs["host"] == "db.abcdefghijklmnopqrst.supabase.co"
        for call in post.call_args_list:
            assert not call.kwargs["allow_redirects"]
            assert "private-detail" not in str(call)
            assert "fixture-only" not in str(call)
        assert json.loads(post.call_args.kwargs["data"])["result"] == {
            "reason": "READ_ERROR"
        }
        with pytest.raises(ValueError, match="project"):
            connect({**cfg, "project": "not-a-project.example.org"})
