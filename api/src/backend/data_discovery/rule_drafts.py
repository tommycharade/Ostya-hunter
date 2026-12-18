"""Offline intent classification and constrained slot filling for rule drafts.

Each synthetic utterance is a training example for a nearest-neighbour text
classifier. Learn IDF weights once. Never learn from or retain a user request.
Only the original literals and validated parameters may enter a definition.
"""

import math
import re
from collections import Counter

from data_discovery.custom import Rule, luhn

TRAINING = {
    "pattern": (
        "literal followed by width digits",
        "prefix literal and width letters",
        "starts with literal then width alphanumeric characters",
        "literal plus exactly width digits",
        "width digits with prefix literal",
        "width digits numbers",
        "width digits",
        "width digits and a luhn check",
        "numbers with width digits",
        "numbers with width digits and a luhn check",
        "starting with literal and width digits",
        "begin with literal and contain width digits",
        "prefix literal followed by width letters",
        "numbers beginning with literal then width digits",
        "start with literal followed by width digits",
        "literal width digits",
        "width digits starting with literal",
        "width digits that start with literal",
        "width digits number that starts with literal",
    ),
    "prefix": (
        "start with literal",
        "prefix literal",
        "prefixed by literal",
    ),
    "suffix": (
        "end with literal",
        "suffix literal",
        "suffixed by literal",
    ),
    "exact": (
        "match literal",
        "exact phrase literal",
        "exact literal",
        "word literal",
        "containing literal",
        "exactly literal",
        "entire phrase literal",
        "text literal",
    ),
    "dictionary": (
        "any of literal literal",
        "either literal or literal",
        "literal or literal",
        "keywords literal literal",
        "words literal and literal",
        "list literal literal literal",
    ),
}
NUMBER_WORDS = (
    "zero one two three four five six seven eight nine ten eleven twelve "
    "thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty"
).split()
NUMBERS = {word: i for i, word in enumerate(NUMBER_WORDS)}
# Avoid interpreting the last number in a range or compound number as
# the full requested length, e.g. "six to eight" or "twenty five".
EXTRA_WIDTH = re.compile(
    r"\b(?:"
    + "|".join(NUMBERS)
    + r"|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)\b",
    re.I,
)
WIDTH = re.compile(
    r"\b([0-9]{1,2}|"
    + "|".join(NUMBERS)
    + r")[ -]+(digits?|numbers?|letters?|alphanumeric(?: characters?)?|characters?)\b",
    re.I,
)
QUOTED = re.compile(r""""([^"\n]{1,64})"|'([^'\n]{1,64})'|“([^”\n]{1,64})”""")
ANCHOR = re.compile(
    r"\b(?:start(?:s|ing)? with|begin(?:s|ning)? with|prefix(?:ed (?:by|with))?|"
    r"end(?:s|ing)? (?:in|with)|suffix(?:ed (?:by|with))?)\s+([@a-z0-9._+-]+)",
    re.I,
)


def features(sentence):
    # Alphabet and verb inflection have no bearing on intent. Preserve
    # the extracted values separately for the actual rule.
    normalized = re.sub(
        r"\bwidth (?:digits|letters|alphanumeric)(?: characters)?\b",
        "width alphabet",
        sentence.lower(),
    )
    normalized = re.sub(
        r"\b(?:start(?:s|ing)?|begin(?:s|ning)?) with\b", "start with", normalized
    )
    normalized = re.sub(r"\bend(?:s|ing)? (?:in|with)\b", "end with", normalized)
    words = re.findall("[a-z]+", normalized)
    return Counter(words + [a + " " + b for a, b in zip(words, words[1:])])


_DOCUMENTS = [
    (intent, features(s)) for intent, texts in TRAINING.items() for s in texts
]
_DF = Counter(term for _, counts in _DOCUMENTS for term in counts)
_IDF = {term: 1 + math.log(len(_DOCUMENTS) / n) for term, n in _DF.items()}


def vector(counts):
    weighted = {t: n * _IDF[t] for t, n in counts.items() if t in _IDF}
    norm = math.sqrt(sum(x * x for x in weighted.values()))
    return {t: x / norm for t, x in weighted.items()}


_MODEL = [(kind, vector(counts)) for kind, counts in _DOCUMENTS]


def classify(sentence):
    query = vector(features(sentence))
    scores = dict.fromkeys(TRAINING, 0.0)
    for kind, example in _MODEL:
        score = sum(q * example.get(token, 0) for token, q in query.items())
        scores[kind] = max(scores[kind], score)
    first, second = sorted(scores, key=scores.get, reverse=True)[:2]
    if scores[first] < 0.45 or scores[first] - scores[second] < 0.08:
        raise ValueError("Ambiguous intent")
    return first


def _extract(description):
    slots = []
    options = {}

    def quote(match):
        slots.append(next(v for v in match.groups() if v is not None))
        return f" \x01{len(slots) - 1}\x02 "

    def modifier(match):
        key = "context" if match[1].lower() in {"near", "context"} else "exclude"
        value = slots[int(match[2])]
        if "," in value or key in options:
            raise ValueError("One context and one exclusion are supported")
        options[key] = [value]
        return " "

    if not 4 <= len(description) <= 360 or not description.isprintable():
        raise ValueError("Invalid description")
    # Slot delimiters cannot appear in printable input. Literal text never
    # participates in intent scoring or in detection of extra conditions.
    text = QUOTED.sub(quote, description)
    text = re.sub(r"\bliteral\b", "exact", text, flags=re.I)
    if any(ch in text for ch in "\"'“”"):
        raise ValueError("Unbalanced quotes")
    text = re.sub(
        r"\b(near|context|except|excluding|exclude|ignore)\s+\x01(\d+)\x02",
        modifier,
        text,
        flags=re.I,
    )
    literals = [slots[int(n)] for n in re.findall(r"\x01(\d+)\x02", text)]
    text = re.sub(r"\x01\d+\x02", "literal", text)
    if re.search(
        r"\b(?:no|not|never|without|unless|except|exclude|excluding|ignore|between|range|at least|at most|up to|case sensitive|near|context|regex|contains only)\b",
        text,
        re.I,
    ):
        raise ValueError("Unsupported qualifier")
    widths = list(WIDTH.finditer(text))
    if len(widths) > 1:
        raise ValueError("Multiple lengths")
    if widths:
        match = widths[0]
        remainder = text[: match.start()] + " " + text[match.end() :]
        if EXTRA_WIDTH.search(remainder) or re.search(
            r"\b(?:digits?|letters?|alphanumeric|symbols?|characters?|dashes?|"
            r"hyphens?|underscores?|trailing|leading|(?:and|then|plus) numbers?)\b",
            remainder,
            re.I,
        ):
            raise ValueError("Specify one length and one character type")
        key, units = match[1].lower(), match[2].lower()
        width = int(key) if key.isdigit() else NUMBERS[key]
        if units.startswith("character") or not 1 <= width <= 32:
            raise ValueError("Specify the character type and length")
        alphabet = (
            "letters"
            if units.startswith("letter")
            else "alphanumeric"
            if units.startswith("alphanumeric")
            else "digits"
        )
        options.update(width=width, alphabet=alphabet)
        text = text[: match.start()] + f" width {alphabet} " + text[match.end() :]
    if re.search(r"\bluhn\b", text, re.I):
        options["checksum"] = True
    elif re.search(r"\b(?:checksum|check digit)\b", text, re.I):
        raise ValueError("Specify Luhn for a numeric checksum")
    if not literals:
        # Accept common unquoted identifiers such as EMP- followed by 8 digits.
        anchor = ANCHOR.search(text)
        if not anchor:
            anchor = re.search(
                r"(?<!\w)([A-Z]{2,12}[-_]?)(?=\s*(?:followed by|then|plus|\+|width)\b)",
                text,
            )
        if anchor:
            word = anchor[1].removesuffix(".")
            if word.lower() in {
                "width",
                "digits",
                "letters",
                "and",
                "or",
                "then",
                "a",
                "the",
            }:
                raise ValueError("Missing literal")
            literals.append(word)
            text = text[: anchor.start(1)] + " literal " + text[anchor.end(1) :]
    text = " ".join(text.lower().replace("+", " plus ").split())
    if len(ANCHOR.findall(text)) > 1 or re.search(
        r"[0-9]|[<>{}|*/\\]|(?<=\w)-(?=\w)", text
    ):
        raise ValueError("Unrecognised constraints")
    if re.search(
        r"\b(?:if|unless|and not|outside|after|before|but|case[- ]sensitive|lowercase|uppercase|optional|variable|columns?|fields?|first|last|longer|shorter|excluding)\b",
        text,
    ):
        raise ValueError("Unsupported condition")
    if (
        widths
        and literals
        and text.index("literal") > text.index("width")
        and not re.search(r"\b(?:prefix\w*|start\w*|begin\w*)\b", text)
    ):
        raise ValueError("Only prefixes can accompany a fixed length")
    kind = classify(text)
    if kind == "exact" and ANCHOR.search(text):
        raise ValueError("Conflicting rule intents")
    if kind == "dictionary":
        if widths or ANCHOR.search(text) or not 2 <= len(literals) <= 8:
            raise ValueError("Quote each keyword")
        value = "\n".join(literals)
    elif kind == "pattern":
        if (
            not widths
            or len(literals) > 1
            or re.search(r"\b(?:or|end\w*|suffix\w*)\b", text)
        ):
            raise ValueError("Specify one fixed format")
        if not literals and re.search(
            r"\b(?:prefix\w*|start\w*|begin\w*|followed)\b", text
        ):
            raise ValueError("Missing prefix")
        value = literals[0] if literals else ""
    else:
        if (
            len(literals) != 1
            or widths
            or re.search(r"\b(?:or|digits?|letters?|alphanumeric)\b", text)
        ):
            raise ValueError("Specify one literal")
        value = literals[0]
    return {"kind": kind, "value": value, **options}


def _positive(definition, variant):
    kind, value = definition["kind"], definition["value"]
    if kind == "pattern":
        chars = {"digits": "1234567890", "letters": "ABCDEF", "alphanumeric": "A1B2C3"}
        body = (chars[definition["alphabet"]] * 7)[
            variant : variant + definition["width"]
        ]
        if definition.get("checksum"):
            body = next(
                body[:-1] + digit for digit in "0123456789" if luhn(body[:-1] + digit)
            )
        return value + body
    if kind == "prefix":
        return value + ("123", "789")[variant]
    if kind == "suffix":
        return ("sample", "example")[variant] + value
    return value.split("\n")[variant if kind == "dictionary" else 0]


def suggest(description):
    """Draft only. The normal test, approval and publication gates still apply."""
    definition = _extract(description)
    rule = Rule(definition)
    context = definition.get("context", [""])[0]
    for variant in (0, 1):
        positive = _positive(definition, variant)
        yes = (context + " " + positive).strip()
        if list(rule.find(yes, [])) != [(len(yes) - len(positive), len(yes))]:
            continue
        # Prefer a near miss to unrelated text, and verify both lines with
        # the same evaluator used at publication.
        for no in (yes + "X", "No identifier here", "___", "---"):
            if not any(rule.find(no, [])):
                return {"definition": definition, "samples": [yes, no]}
    raise ValueError("Unable to generate contrasting examples")
