"""Rules v1. Keep this standalone module identical in the scanner and API images.

No user expression is evaluated directly. Advanced patterns are parsed into a
small fixed-width grammar. The API uses this same evaluator for synthetic tests.
"""

import re

ALPHABETS = {"digits": "[0-9]", "letters": "[A-Za-z]", "alphanumeric": "[A-Za-z0-9]"}
ATOMS = {
    r"\d": "[0-9]",
    "[0-9]": "[0-9]",
    "[A-Z]": "[A-Z]",
    "[a-z]": "[a-z]",
    "[A-Za-z]": "[A-Za-z]",
    "[A-Z0-9]": "[A-Z0-9]",
    "[A-Za-z0-9]": "[A-Za-z0-9]",
    r"\.": r"\.",
    r"\-": "-",
    r"\_": "_",
}
TOKEN = r"[\w@.+-]"
KINDS = {"pattern", "exact", "dictionary", "prefix", "suffix", "regex"}


def check(ok):
    if not ok:
        raise ValueError("Invalid custom detector.")


def literal(value, limit=64):
    check(
        isinstance(value, str)
        and 1 <= len(value) <= limit
        and value == value.strip()
        and value.isprintable()
    )
    return value


def fixed_pattern(value):
    """Only known character classes, literals and exact repeat counts."""
    remaining = literal(value, 160).removeprefix(r"\b").removesuffix(r"\b")
    parts = []
    length = 0
    while remaining:
        token = next((a for a in ATOMS if remaining.startswith(a)), None)
        if token:
            parts.append(ATOMS[token])
            remaining = remaining[len(token) :]
        else:
            check(re.fullmatch(r"[A-Za-z0-9 _@:/-]", remaining[0]))
            parts.append(re.escape(remaining[0]))
            remaining = remaining[1:]
        repeat = re.match(r"\{([1-9][0-9]?)\}", remaining)
        if repeat:
            parts.append(repeat[0])
            remaining = remaining[repeat.end() :]
        length += int(repeat[1]) if repeat else 1
    check(3 <= length <= 64)
    return "".join(parts)


def terms(raw):
    check(isinstance(raw, list) and len(raw) <= 16)
    return {literal(item).casefold() for item in raw}


def luhn(number):
    total = 0
    for i, digit in enumerate(reversed(number)):
        val = int(digit) * (1 + i % 2)
        total += val - 9 if val > 9 else val
    return total % 10 == 0


class Rule:
    def __init__(self, definition):
        check(isinstance(definition, dict))
        kind = definition.get("kind")
        check(isinstance(kind, str) and kind in KINDS)
        allowed = {"kind", "value", "context", "exclude"}
        if kind == "pattern":
            allowed.update({"alphabet", "width", "checksum"})
        check(definition.keys() <= allowed)
        self.context = terms(definition.get("context", []))
        self.exclude = terms(definition.get("exclude", []))
        self.checksum = definition.get("checksum", False)
        check(type(self.checksum) is bool)
        value = definition.get("value")
        check(isinstance(value, str))
        flags = re.IGNORECASE
        left, right = r"(?<!\w)", r"(?!\w)"
        if kind == "pattern":
            width, alphabet = definition.get("width"), definition.get("alphabet")
            check(type(width) is int and 1 <= width <= 32)
            check(isinstance(alphabet, str) and alphabet in ALPHABETS)
            check(not self.checksum or (alphabet == "digits" and width >= 2))
            check(3 <= len(value) + width <= 64)
            expr = re.escape(literal(value, 32) if value else "")
            expr += f"({ALPHABETS[alphabet]}{{{width}}})"
        elif kind == "regex":
            expr, flags = fixed_pattern(value), 0
        elif kind in ("prefix", "suffix"):
            anchor = re.escape(literal(value, 32))
            check(len(value) >= 2)
            extra = TOKEN + "{1,64}"
            expr = anchor + extra if kind == "prefix" else extra + anchor
            left, right = "(?<!" + TOKEN + ")", "(?!" + TOKEN + ")"
        else:
            words = value.split("\n") if kind == "dictionary" else [value]
            check(1 <= len(words) <= 32)
            for word in words:
                check(len(literal(word)) >= 2)
            expr = (
                "(?:"
                + "|".join(map(re.escape, sorted(words, key=len, reverse=True)))
                + ")"
            )
        self.pattern = re.compile(left + expr + right, flags)

    def find(self, text, fields):
        field_context = {name.casefold() for name in fields}
        for hit in self.pattern.finditer(text):
            if hit[0].casefold() in self.exclude:
                continue
            if self.checksum and not luhn(hit[1]):
                continue
            if self.context and not field_context.intersection(self.context):
                before = text[max(0, hit.start() - 64) : hit.start()].casefold()
                after = text[hit.end() : hit.end() + 64].casefold()
                if not any(term in before or term in after for term in self.context):
                    continue
            yield hit.start(), hit.end()
