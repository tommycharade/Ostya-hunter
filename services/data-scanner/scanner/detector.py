"""Pilot recognisers. Never return matched values or explanations."""

import re

import spacy
from presidio_analyzer import AnalyzerEngine, PatternRecognizer, Pattern
from presidio_analyzer.nlp_engine import SpacyNlpEngine
from presidio_analyzer.predefined_recognizers import EmailRecognizer
from tldextract import TLDExtract
from scanner.recognizer import recognizers

THRESHOLD = {
    "EMAIL_ADDRESS": 0.5,
    "CREDIT_CARD": 0.5,
    "IBAN_CODE": 0.5,
    "UK_NINO": 0.75,
    "UK_POSTCODE": 0.75,
}
WINDOW = 4096
OVERLAP = 320


class OfflineEmailRecognizer(EmailRecognizer):
    """Use the locked public suffix snapshot without HTTP or disk caching."""

    domains = TLDExtract(suffix_list_urls=(), cache_dir=None)

    # Treat an unquoted key at a log-field boundary as metadata. Replace
    # only the separator so Unicode offsets still point into the source field.
    assignment = re.compile(r"(?:^|[\s,;|\[({:])([A-Za-z_][\w.-]{0,127})=")

    def analyze(self, text, entities, nlp_artifacts=None, regex_flags=None):
        normalized = self.assignment.sub(lambda m: m[0][:-1] + " ", text)
        return super().analyze(normalized, entities, nlp_artifacts, regex_flags)

    def validate_result(self, pattern_text: str) -> bool:
        local, _, host = pattern_text.rpartition("@")
        if not local or ".." in local or "_" in host:
            return False
        return bool(self.domains(host).fqdn)


class Detector:
    def __init__(self, customer_prefix="", allow=(), *, custom=()):
        # Inject the packaged model directly. No spaCy downloader at startup.
        engine = SpacyNlpEngine()
        engine.nlp = {"en": spacy.load("en_core_web_sm")}
        self.analyzer = AnalyzerEngine(nlp_engine=engine, supported_languages=["en"])
        self.analyzer.registry.remove_recognizer("EmailRecognizer")
        self.analyzer.registry.add_recognizer(OfflineEmailRecognizer())
        self.allow = set(allow)
        self.custom = recognizers(custom)
        patterns = {
            "UK_NINO": r"\b(?!(?:BG|GB|NK|KN|TN|NT|ZZ))[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z](?:[ ]?\d{2}){3}[ ]?[A-D]\b",
            "UK_POSTCODE": r"\b(?:GIR ?0AA|[A-PR-UWYZ][A-HK-Y]?\d[\dA-Z]? ?\d[ABD-HJLNP-UW-Z]{2})\b",
        }
        if customer_prefix:
            if not re.fullmatch("[A-Z]{2,10}", customer_prefix):
                raise ValueError("invalid profile")
            patterns["CUSTOMER_ID"] = rf"\b{customer_prefix}-[0-9]{{6,12}}\b"
        # Pin the recogniser set for UK patterns even when upstream adds defaults.
        self.threshold = {**THRESHOLD, **{key: 0.75 for key in patterns}}
        for key, pattern in patterns.items():
            self.analyzer.registry.recognizers = [
                r
                for r in self.analyzer.registry.recognizers
                if key not in r.supported_entities
            ]
            self.analyzer.registry.add_recognizer(
                PatternRecognizer(
                    supported_entity=key,
                    patterns=[Pattern(name=key, regex=pattern, score=0.85)],
                )
            )

    def with_custom(self, custom):
        from copy import copy

        scoped = copy(self)
        scoped.custom = recognizers(custom)
        return scoped

    def find(self, text, position, context):
        for recognizer in self.custom:
            for hit in recognizer.results(text, context):
                yield {
                    "entity": hit.entity_type,
                    "position": position,
                    "offset": hit.start,
                    "score": hit.score,
                }

        ends = {}
        for start in range(0, len(text), WINDOW - OVERLAP):
            segment = text[start : start + WINDOW]
            matches = self.analyzer.analyze(
                text=segment,
                language="en",
                entities=list(self.threshold),
                context=context,
                allow_list=list(self.allow),
            )
            for hit in sorted(matches, key=lambda h: (h.start, -h.end, -h.score)):
                kind = hit.entity_type
                if hit.score < self.threshold[kind] or start + hit.start < ends.get(
                    kind, 0
                ):
                    continue
                if start + WINDOW < len(text) and hit.end == WINDOW:
                    continue
                ends[kind] = start + hit.end
                yield {
                    "entity": kind,
                    "position": position,
                    "offset": start + hit.start,
                    "score": round(hit.score, 4),
                }
            if start + WINDOW >= len(text):
                break
