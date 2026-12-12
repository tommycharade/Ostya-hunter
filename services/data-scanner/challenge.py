"""Frozen synthetic challenge. Each literal is scored once, with no detector tuning."""

import csv
import io
import json

from evaluate import score
from scanner.detector import Detector
from scanner.extract import inspect

# Positive examples, then lookalikes. Account strings use synthetic check digits.
CASES = {
    "EMAIL_ADDRESS": (
        [
            "finance@example.net",
            "ops.uk+scan@example.com",
            "dev_team@qa.example.org",
            "a-b@example.co.uk",
            "TEST@example.org",
            "it.help@example.net",
            "alerts+1@stage.example.com",
            "v2@sub-domain.example.net",
        ],
        [
            "help at example.com",
            "example.org",
            "qa@localhost",
            "dev@team.invalid",
            "name@example",
            "report @ example.net",
            "@example.co.uk",
            "ops#example.com",
        ],
    ),
    "UK_NINO": (
        [
            "CE 10 20 30 A",
            "JS401293D",
            "PX 90 01 00 B",
            "AW 32 10 98 C",
            "SR170007B",
            "WX 21 00 05 D",
            "YE020384A",
            "LC 33 44 55 B",
        ],
        [
            "BG 10 20 30 A",
            "TN401293D",
            "PQ 90 01 00 B",
            "AW 32 10 98 F",
            "SR17007B",
            "WX 21 00 D",
            "YE0203845A",
            "LC 33 44 5 B",
        ],
    ),
    "UK_POSTCODE": (
        [
            "GIR 0AA",
            "M1 1AE",
            "B33 8TH",
            "CR2 6XH",
            "DN55 1PT",
            "EC1A 1BB",
            "W1A 0AX",
            "BT71AA",
        ],
        [
            "AA1 1CI",
            "Q1 3AA",
            "GIR 1AZ",
            "EC1A 1B",
            "DN55 111",
            "SW1A 2AZX",
            "X00 00",
            "M1-1AE",
        ],
    ),
    "CUSTOMER_ID": (
        [
            "ORG-000001",
            "ORG-2048417",
            "ORG-43210178",
            "ORG-001232478",
            "ORG-1110022093",
            "ORG-03989941003",
            "ORG-004200008102",
            "ORG-123456",
        ],
        [
            "OTHER-000001",
            "ORG-12345",
            "ORG-1234567890123",
            "ORG-00A000",
            "xORG-012345",
            "ORG-999111X",
            "ORG 123456",
            "ORG_000010",
        ],
    ),
    "CREDIT_CARD": (
        [
            "4242424242424242",
            "5555 5555 5555 4444",
            "378282246310005",
            "6011-1111-1111-1117",
            "4000 0000 0000 0002",
            "3530111333300000",
            "30569309025904",
            "5105 1051 0510 5100",
        ],
        [
            "4242424242424243",
            "5555 5555 5555 4443",
            "378282246310006",
            "6011-1111-1111-1116",
            "4000 0000 0000 0003",
            "3530111333300001",
            "30569309025905",
            "5105 1051 0510 5101",
        ],
    ),
    "IBAN_CODE": (
        [
            "GB34TEST12345612340000",
            "GB46 MOCK 1234 5612 3400 01",
            "DE86 0000 0000 0000 0012 34",
            "FR4900000000000000000000001",
            "NL69TEST0000000001",
            "IE75 TEST 0000 0000 0000 00",
            "ES28 0000 0000 0000 0000 0002",
            "BE70000000000003",
        ],
        [
            "GB35TEST12345612340000",
            "GB47 MOCK 1234 5612 3400 01",
            "DE85 0000 0000 0000 0012 34",
            "FR4800000000000000000000001",
            "NL68TEST0000000001",
            "IE76 TEST 0000 0000 0000 00",
            "ES29 0000 0000 0000 0000 0002",
            "BE71000000000003",
        ],
    ),
}


def payload(index, value):
    prefix = (
        "Réf, ",
        "Batch ",
        "UK: ",
        "⚑ ",
        "Line two → ",
        "Review [",
        "Note=",
        "ID / ",
    )[index]
    text = prefix + value + ("]" if index == 5 else ".")
    output = io.StringIO()
    csv.writer(output).writerows([["note"], [text]])
    fmt = ("text", "json", "jsonl", "csv")[index % 4]
    raw = {
        "text": text,
        "json": json.dumps({"data": [text]}),
        "jsonl": json.dumps({"note": text}) + "\n",
        "csv": output.getvalue(),
    }[fmt]
    return fmt, raw.encode(), len(prefix)


def evaluate():
    detector = Detector("ORG")
    counts = {kind: {"tp": 0, "fp": 0, "fn": 0} for kind in CASES}
    failures = []
    samples = 0
    for label, pairs in CASES.items():
        for positive, values in zip((True, False), pairs, strict=True):
            for index, value in enumerate(values):
                fmt, raw, offset = payload(index, value)
                result = inspect(raw, fmt, detector)
                assert result["outcome"] == "FULL"
                pending = positive
                samples += 1
                for hit in result["hits"]:
                    kind = hit["entity"]
                    if pending and kind == label and hit["offset"] == offset:
                        counts[kind]["tp"] += 1
                        pending = False
                    else:
                        counts[kind]["fp"] += 1
                        failures.append([label, positive, index, fmt, "extra", kind])
                if pending:
                    counts[label]["fn"] += 1
                    failures.append([label, positive, index, fmt, "miss", label])
    for data in counts.values():
        tp = data["tp"]
        data["precision"] = score(tp, tp + data["fp"])
        data["recall"] = score(tp, tp + data["fn"])
    return {
        "corpus": "challenge-v1",
        "samples": samples,
        "classes": counts,
        "errors": failures,
    }


if __name__ == "__main__":
    print(json.dumps(evaluate(), indent=2))
