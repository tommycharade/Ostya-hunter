"""Re-run the two historical suites using their original labels."""

import json

import challenge
import evaluate


def test_original_generator_has_no_new_misses_or_extras(capsys):
    evaluate.main()
    report = json.loads(capsys.readouterr().out)
    assert report["samples"] == 2400
    assert len(report["strata"]) == 24
    for stratum, data in report["strata"].items():
        assert (data["tp"], data["fp"], data["fn"]) == (50, 0, 0), stratum


def test_original_challenge_has_no_misses_or_extras():
    report = challenge.evaluate()
    assert report["samples"] == 96
    assert not report["errors"]
    assert len(report["classes"]) == 6
    for label, data in report["classes"].items():
        assert (data["tp"], data["fp"], data["fn"]) == (8, 0, 0), label
