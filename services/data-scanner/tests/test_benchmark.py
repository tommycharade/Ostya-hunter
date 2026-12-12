import pytest

from benchmark import evaluate, passes, validate, tallies
from corpus import Case, cases, fingerprint, FINGERPRINT


def test_frozen_distribution_cannot_lose_cases_or_change_labels():
    records = list(cases())
    assert len(records) == len(set(c.raw for c in records)) == 2880
    assert fingerprint(records) == FINGERPRINT
    validate(records)
    with pytest.raises(ValueError):
        validate(records[:-1])
    with pytest.raises(ValueError):
        validate([records[1], *records[1:]])


def test_misplaced_extra_and_duplicate_hits_are_charged_to_the_returned_class():
    case = Case("UK_POSTCODE", "json", 0, True, b"", (0, 2), 4)
    valid = dict(entity="UK_POSTCODE", position=[0, 2], offset=4)
    other = dict(valid, entity="CREDIT_CARD")
    wrong_path = dict(valid, position=[0, 1])
    wrong_offset = dict(valid, offset=3)
    counts = tallies(case, [other, wrong_path, wrong_offset])
    assert counts["UK_POSTCODE"] == (0, 2, 1)
    assert counts["CREDIT_CARD"] == (0, 1, 0)
    assert tallies(case, [valid, valid])["UK_POSTCODE"] == (1, 1, 0)
    with pytest.raises(ValueError):
        tallies(case, [dict(valid, entity="UNEXPECTED")])


def test_gates_use_unrounded_ratios_and_reject_undefined_metrics():
    assert passes(95, 5, 5)
    assert passes(90, 0, 10)
    assert not passes(0, 0, 0)
    assert not passes(94999, 5001, 0)
    assert not passes(89999, 0, 10001)


def test_a_failed_extraction_never_counts_as_a_clean_negative():
    def broken(raw, fmt, detector):
        return {"outcome": "MALFORMED", "hits": []}

    report = evaluate(None, extract=broken)
    assert not report["passed"]
    assert report["extraction"]["full"] == 0
    assert report["classes"]["UK_NINO"]["fn"] == 240
    assert report["classes"]["UK_NINO"]["precision"] is None
