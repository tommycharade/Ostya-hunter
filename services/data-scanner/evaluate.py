"""Version 1 synthetic challenge set. Run once per detector release without tuning."""

import json
import math
import resource
import time
from scanner.detector import Detector
from scanner.extract import inspect


def score(hit, total):
    if not total:
        return None
    p = hit / total
    z = 1.96
    mid = p + z * z / (2 * total)
    delta = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total))
    return [
        round(value, 4)
        for value in [
            p,
            (mid - delta) / (1 + z * z / total),
            (mid + delta) / (1 + z * z / total),
        ]
    ]


def cases(i):
    return {
        "EMAIL_ADDRESS": (f"pilot+{i}@example.org", f"pilot{i} at example.org"),
        "UK_NINO": (f"AB {i % 90 + 10} 34 56 C", f"QQ {i % 90 + 10} 34 56 C"),
        "UK_POSTCODE": (f"SW1A {i % 10}AA", f"SW1A {i % 10}00"),
        "CREDIT_CARD": ("4111 1111 1111 1111", "4111 1111 1111 1112"),
        "IBAN_CODE": ("GB82 WEST 1234 5698 7654 32", "GB83 WEST 1234 5698 7654 32"),
        "CUSTOMER_ID": (f"ACCT-{i:06d}", f"ACCT-{i:04d}"),
    }


def main():
    start = time.monotonic()
    detector = Detector("ACCT")
    loaded = time.monotonic()
    stats = {}
    size = 0
    for i in range(200):
        fmt = ("text", "json", "csv", "jsonl")[i % 4]
        for label, pair in cases(i).items():
            key = label + "-" + fmt
            counts = stats.setdefault(key, [0, 0, 0])
            for j, value in enumerate(pair):
                text = "Résumé " + value
                payload = {
                    "text": text,
                    "json": json.dumps({"data": [text]}),
                    "jsonl": json.dumps({"field": text}) + "\n",
                    "csv": "field\n" + text,
                }[fmt].encode()
                size += len(payload)
                row = inspect(payload, fmt, detector)
                assert row["outcome"] == "FULL"
                hits = row["hits"]
                correct = not j and any(
                    hit["entity"] == label and hit["offset"] == 7 for hit in hits
                )
                counts[0] += int(correct)
                counts[1] += len(hits) - int(correct)
                counts[2] += int(not j and not correct)
    results = {
        key: {
            "tp": tp,
            "fp": fp,
            "fn": fn,
            "precision": score(tp, tp + fp),
            "recall": score(tp, tp + fn),
        }
        for key, (tp, fp, fn) in stats.items()
    }
    print(
        json.dumps(
            {
                "corpus": "synthetic-v1",
                "samples": 2400,
                "source_bytes": size,
                "load_seconds": loaded - start,
                "warm_seconds": time.monotonic() - loaded,
                "maxrss_native": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                "strata": results,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
