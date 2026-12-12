"""Score the frozen benchmark. Print aggregate results only and fail closed."""

import json
from collections import Counter
from itertools import product

import scanner
from corpus import (
    FORMATS,
    LABELS,
    PER_FORMAT,
    PREFIX,
    VERSION,
    FINGERPRINT,
    cases,
    fingerprint,
)
from evaluate import score
from scanner.detector import Detector
from scanner.extract import inspect


def validate(records):
    counts = Counter((c.label, c.fmt, c.positive) for c in records)
    required = Counter({key: 60 for key in product(LABELS, FORMATS, (True, False))})
    if (
        PER_FORMAT != 60
        or len(records) != 2880
        or counts != required
        or fingerprint(records) != FINGERPRINT
    ):
        raise ValueError(
            "Incomplete or changed corpus. Version and review new ground truth separately."
        )


def tallies(case, hits):
    """Return TP, FP, FN per affected class. Consume each expected hit once."""
    extra = Counter()
    found = False
    for hit in hits:
        label = hit["entity"]
        if label not in LABELS:
            raise ValueError("Unexpected detector label")
        if (
            case.positive
            and not found
            and label == case.label
            and tuple(hit["position"]) == case.path
            and hit["offset"] == case.offset
        ):
            found = True
        else:
            extra[label] += 1
    result = {label: (0, count, 0) for label, count in extra.items()}
    result[case.label] = (
        int(found),
        extra[case.label],
        int(case.positive and not found),
    )
    return result


def passes(tp, fp, fn):
    return tp > 0 and tp * 100 >= 95 * (tp + fp) and tp * 100 >= 90 * (tp + fn)


def metrics(values):
    tp, fp, fn = values["tp"], values["fp"], values["fn"]
    return dict(
        positive=values["positive"],
        negative=values["negative"],
        tp=tp,
        fp=fp,
        fn=fn,
        precision=score(tp, tp + fp),
        recall=score(tp, tp + fn),
    )


def evaluate(detector, extract=inspect):
    records = list(cases())
    validate(records)
    totals = {label: Counter() for label in LABELS}
    strata = {(label, fmt): Counter() for label, fmt in product(LABELS, FORMATS)}
    full = Counter()
    errors = []
    for case in records:
        result = extract(case.raw, case.fmt, detector)
        complete = result["outcome"] == "FULL"
        full[case.fmt] += int(complete)
        count = "positive" if case.positive else "negative"
        totals[case.label][count] += 1
        strata[case.label, case.fmt][count] += 1
        for label, (tp, fp, fn) in tallies(case, result["hits"]).items():
            values = {"tp": tp, "fp": fp, "fn": fn}
            totals[label].update(values)
            strata[label, case.fmt].update(values)
            if (fp or fn or not complete) and len(errors) < 32:
                errors.append(
                    [
                        case.label,
                        case.fmt,
                        case.number,
                        case.positive,
                        label,
                        fp,
                        fn,
                        result["outcome"],
                    ]
                )
    by_class = {
        label: {**metrics(v), "passed": passes(v["tp"], v["fp"], v["fn"])}
        for label, v in totals.items()
    }
    return {
        "corpus": VERSION,
        "sha256": FINGERPRINT,
        "samples": len(records),
        "language": "en",
        "profile": getattr(scanner, "PROFILE", "uk-english-pilot-v1"),
        "parser": getattr(scanner, "PARSER", "utf8-ordinal-v1"),
        "customer_prefix": PREFIX,
        "minimum": {"precision": 0.95, "recall": 0.90},
        "extraction": {"full": sum(full.values()), "by_format": dict(full)},
        "classes": by_class,
        "strata": {label + "-" + fmt: metrics(v) for (label, fmt), v in strata.items()},
        "error_examples": errors,
        "passed": sum(full.values()) == len(records)
        and all(s["passed"] for s in by_class.values()),
    }


if __name__ == "__main__":
    report = evaluate(Detector(PREFIX))
    print(json.dumps(report, indent=2, sort_keys=True))
    raise SystemExit(0 if report["passed"] else 1)
