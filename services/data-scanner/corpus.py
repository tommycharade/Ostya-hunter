"""Deterministic, synthetic English benchmark. No production imports or external data."""

import csv
import hashlib
import io
import json
from dataclasses import dataclass

FORMATS = ("text", "csv", "json", "jsonl")
LABELS = (
    "EMAIL_ADDRESS",
    "UK_NINO",
    "UK_POSTCODE",
    "CREDIT_CARD",
    "IBAN_CODE",
    "CUSTOMER_ID",
)
PREFIX = "LAB"
PER_FORMAT = 60
VERSION = "mixed-records-v1"
FINGERPRINT = "fe68d02e507001cb0d606034d215896e02efe728b8fb3f59cc5a71b4f78ed75d"


@dataclass(frozen=True)
class Case:
    label: str
    fmt: str
    number: int
    positive: bool
    raw: bytes
    path: tuple[int, ...]
    offset: int

    def digest_record(self):
        return (
            json.dumps(
                [
                    self.label,
                    self.fmt,
                    self.number,
                    self.positive,
                    self.raw.decode(),
                    self.path,
                    self.offset,
                ],
                separators=(",", ":"),
            ).encode()
            + b"\n"
        )


def grouped(value, separator):
    return separator.join(value[i : i + 4] for i in range(0, len(value), 4))


def card(i, serial):
    # Offline checksum exercise. Never used for payment.
    stem = ("4999", "5299", "3599", "6599")[i % 4] + f"{serial:011d}"
    total = sum(
        sum(map(int, str(int(n) * (2 if j % 2 == 0 else 1))))
        for j, n in enumerate(stem)
    )
    sep = ("", " ", "-")[i % 3]
    return tuple(grouped(stem + str((delta - total) % 10), sep) for delta in (0, 1))


def iban(i, serial):
    # Compute MOD-97 on fictional bank codes and account references.
    country, body = (
        ("GB", f"DEMO{serial:014d}"),
        ("NL", f"DEMO{serial:010d}"),
        ("IE", f"FAKE{serial:014d}"),
        ("BE", f"{serial:012d}"),
    )[i % 4]
    expanded = "".join(str(int(c, 36)) for c in body + country + "00")
    digits = 98 - int(expanded) % 97
    sep = " " if (i // 4) % 2 else ""
    return tuple(grouped(f"{country}{d:02d}{body}", sep) for d in (digits, digits + 1))


def examples(label, i):
    serial = 100000 + (3701 * i + 7193) % 900000
    if label == "EMAIL_ADDRESS":
        local = ("hub.", "desk+", "NORTH_", "shift-", "alerts.ops+", "abc")[
            i % 6
        ] + str(serial)
        host = (
            "eu.example.com",
            "example.org",
            "inbox.example.net",
            "unit-2.example.co.uk",
            "example.com",
        )[i % 5]
        return f"{local}@{host}", (
            f"{local}@invalid",
            f"{local} at {host}",
            f"{local}@service.invalid",
            f"@box{serial}.{host}",
            f"{local}..copy@{host}",
            f"{local}@test_node.{host}",
            f"{local}@ {host}",
        )[i % 7]
    if label == "UK_NINO":
        prefix = ("JC", "LA", "NW", "PR", "ST", "TE", "WB")[i % 7]
        suffix = "ABCD"[i % 4]
        digits = str(serial)
        number = (
            digits if (i // 4) % 2 else " ".join([digits[:2], digits[2:4], digits[4:]])
        )
        sep = " " if " " in number else ""
        good = sep.join((prefix, number, suffix))
        return good, (
            "ZZ" + good[2:],
            good[:-1] + "G",
            good[:-2],
            "Z" + good,
            good + "9",
        )[i % 5]
    if label == "UK_POSTCODE":
        area = ("LS1", "E14", "W1F", "EH3", "WC2R", "CF10", "L3", "BS8")[i % 8]
        letters = "ABDEFGHJLNPQRSTUWXYZ"
        ending = (
            f"{serial % 10}{letters[(i // 8) % 20]}{letters[(i // 160 + 3 * i) % 20]}"
        )
        good = area + (" " if i % 3 else "") + ending
        return good, (
            good[:-1] + "I",
            "X" + good[1:],
            good + "Y",
            area + "-" + ending,
            good[:-1] + "0",
        )[i % 5]
    if label == "CUSTOMER_ID":
        number = str(serial).zfill(6 + i % 7)
        good = f"{PREFIX}-{number}"
        return good, (
            "OTHER-" + number,
            "LAB-" + number[-5:],
            "LAB-" + number.zfill(13),
            good + "X",
            "_" + good,
            "LAB/" + number,
        )[i % 6]
    if label == "CREDIT_CARD":
        return card(i, serial)
    if label == "IBAN_CODE":
        return iban(i, serial)
    raise ValueError("Unexpected class")


def record(fmt, text):
    if fmt == "text":
        return text.encode(), (0,)
    if fmt == "csv":
        stream = io.StringIO(newline="")
        csv.writer(stream, quoting=csv.QUOTE_ALL).writerows(
            [("scope", "message"), ("old", "no result"), ("uat", text)]
        )
        return stream.getvalue().encode(), (2, 1)
    if fmt == "json":
        return json.dumps({"ref": None, "events": [None, {"note": text}]}).encode(), (
            0,
            1,
            1,
            0,
        )
    if fmt == "jsonl":
        return (
            '{"ok":null}\n' + json.dumps({"items": [text]}, ensure_ascii=False) + "\n"
        ).encode(), (1, 0, 0)
    raise ValueError("Unknown format")


def cases():
    for label in LABELS:
        for f, fmt in enumerate(FORMATS):
            for n in range(PER_FORMAT):
                # Rotate context and formatting independently of the file type.
                i = (n * 73 + f * PER_FORMAT * 73) % (PER_FORMAT * len(FORMATS))
                lead, end = (
                    ("Request received: ", "."),
                    ("record.value=", "; checked"),
                    ("Résumé, «", "»"),
                    ('Field "', '" archived'),
                    ("Updated by team\nreference=", "\nNext entry"),
                    ("✉  ", ""),
                    ("Service [", "]"),
                    ("change_id=", " | queued"),
                    ("Customer said, ", " — done"),
                    ("audit: ", ", retry"),
                    ("incoming=", ""),
                    ("trace (", ")"),
                )[(n + f) % 12]
                if n == 59:
                    lead = "log " * 1022 + lead
                for positive, value in zip(
                    (True, False), examples(label, i), strict=True
                ):
                    raw, path = record(fmt, lead + value + end)
                    yield Case(label, fmt, n, positive, raw, path, len(lead))


def fingerprint(records):
    return hashlib.sha256(
        b"".join(item.digest_record() for item in records)
    ).hexdigest()
