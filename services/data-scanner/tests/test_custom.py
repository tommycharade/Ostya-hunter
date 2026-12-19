from uuid import uuid4

import pytest
from scanner.custom import Rule
from scanner.detector import Detector
from scanner.extract import inspect


def rule(**extras):
    return dict(kind="pattern", value="EMP-", width=8, alphabet="digits", **extras)


@pytest.mark.parametrize(
    "definition,yes,no",
    [
        (rule(), "EMP-12345678", "EMP-123456789"),
        (rule(context=["payroll"]), "Payroll EMP-12345678", "test EMP-12345678"),
        ({"kind": "prefix", "value": "REF-"}, "REF-AB99", "XREF-A"),
        (
            {"kind": "suffix", "value": "@example.test"},
            "x@example.test",
            "x@example.testing",
        ),
        ({"kind": "exact", "value": "Project Owl"}, "a PROJECT OWL.", "Project Owls"),
        (
            {"kind": "dictionary", "value": "OWL\nROBIN", "exclude": ["owl"]},
            "robin",
            "owl",
        ),
        ({"kind": "regex", "value": r"\b[A-Z]{3}-\d{4}\b"}, "HQZ-4567", "HQZ-456"),
        (
            dict(kind="pattern", value="", width=16, alphabet="digits", checksum=True),
            "4111111111111111",
            "4111111111111112",
        ),
    ],
)
def test_examples(definition, yes, no):
    compiled = Rule(definition)
    assert list(compiled.find(yes, []))
    assert not list(compiled.find(no, []))


@pytest.mark.parametrize(
    "pattern",
    ["", r"(a+)+", r".*", "[Z-A]", r"\d{500}", r"aaa|bbb", "ABC{3,9}", r"\1", r"\b"],
)
def test_unsafe_patterns(pattern):
    with pytest.raises(ValueError):
        Rule({"kind": "regex", "value": pattern})


def test_presidio_scoped_and_offline():
    entity = "CUSTOM_" + uuid4().hex
    chosen = Detector(
        custom=[dict(entity=entity, definition=rule(context=["payroll"]))]
    )
    raw = b'{"payroll":"EMP-12345678","record":"EMP-12345678","other":"fiction@example.com"}'
    result = inspect(raw, "json", chosen)
    assert [h["entity"] for h in result["hits"]] == [entity, "EMAIL_ADDRESS"]
    assert "EMP-" not in str(result)
    assert not list(Detector().find("EMP-12345678", [], ["payroll"]))
    text = "X " * 2046 + "EMP-12345678"
    hits = list(chosen.find(text, [], ["payroll"]))
    assert [(h["entity"], h["offset"]) for h in hits] == [(entity, 4092)]


def test_table_scoped_rules_do_not_leak_to_the_next_job():
    from scanner.supabase import inspect_rows

    base = Detector()
    entity = "CUSTOM_" + uuid4().hex
    chosen = base.with_custom(
        [dict(entity=entity, definition=rule(context=["payroll"]))]
    )
    records = [("EMP-12345678", "EMP-12345678"), ("EMP-123", None)]
    columns = ["payroll", "note"]
    report = inspect_rows(records, columns, chosen, 10, 10000)
    assert report["columns"]["payroll"]["matches"] == {entity: 1}
    assert not report["columns"]["note"]["matches"]
    assert "EMP-" not in str(report)
    following = inspect_rows(records, columns, base, 10, 10000)
    assert not following["columns"]["payroll"]["matches"]
