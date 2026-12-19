"""Job-local Presidio recognisers, never registered on a shared engine."""

import re

from presidio_analyzer import EntityRecognizer, RecognizerResult
from scanner.custom import Rule


class CustomRecognizer(EntityRecognizer):
    def __init__(self, entity, definition):
        if not re.fullmatch(r"CUSTOM_[0-9a-f]{32}", entity):
            raise ValueError("Invalid entity")
        self.rule = Rule(definition)
        self.entity = entity
        super().__init__(supported_entities=[entity], name=entity)

    def load(self):
        pass

    def analyze(self, text, entities, nlp_artifacts=None):
        return list(self.results(text, [])) if self.entity in entities else []

    def results(self, text, context):
        # Evaluate the entire bounded field once, preserving CSV and JSON keys.
        # Stream spans so extract's 500-hit cap also bounds custom recognisers.
        for start, end in self.rule.find(text, context):
            yield RecognizerResult(
                entity_type=self.entity, start=start, end=end, score=1.0
            )


def recognizers(custom):
    if not isinstance(custom, (list, tuple)) or len(custom) > 8:
        raise ValueError("Invalid detector set")
    rules = [CustomRecognizer(**item) for item in custom]
    if len({r.entity for r in rules}) != len(rules):
        raise ValueError("Duplicate detector")
    return rules
