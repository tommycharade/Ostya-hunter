"""Offsets are character positions within a field. Paths use ordinal keys."""

import csv
import io
import json

MAX_BYTES = 2 * 1024 * 1024


def reject(*_):
    raise ValueError("invalid input")


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            reject()
        result[key] = value
    return result


def fields(value, path, context):
    if len(path) > 24:
        reject()
    if isinstance(value, dict):
        for index, (key, child) in enumerate(value.items()):
            yield from fields(child, path + [index], context + [key[:128]])
    elif isinstance(value, list):
        for index, child in enumerate(value):
            yield from fields(child, path + [index], context)
    elif value is not None:
        yield str(value), path, context


def segments(raw, fmt):
    text = raw.decode("utf-8-sig")
    if text.startswith(("%PDF-", "PK\x03\x04")) or any(
        ord(c) < 32 and c not in "\r\n\t" for c in text
    ):
        reject()
    if fmt == "text":
        yield text, [0], []
    elif fmt == "csv":
        rows = csv.reader(io.StringIO(text, newline=""), strict=True)
        header = next(rows, [])
        if (
            not header
            or len(header) != len(set(header))
            or any(not h.strip() for h in header)
        ):
            reject()
        for i, row in enumerate(rows, 1):
            if len(row) != len(header):
                reject()
            for j, cell in enumerate(row):
                yield cell, [i, j], [header[j][:128]]
    elif fmt in ("json", "jsonl"):
        lines = io.StringIO(text) if fmt == "jsonl" else [text]
        if not text.strip():
            reject()
        for i, line in enumerate(lines):
            obj = json.loads(line, object_pairs_hook=unique, parse_constant=reject)
            yield from fields(obj, [i], [])
    else:
        reject()


def inspect(raw, fmt, detector):
    hits = []
    count = assessable = 0
    if len(raw) > MAX_BYTES:
        return {"hits": [], "outcome": "OVERSIZE", "fields": 0}
    try:
        for text, path, context in segments(raw, fmt):
            count += 1
            if count > 10000:
                return {"outcome": "FIELD_LIMIT", "hits": hits, "fields": count - 1}
            assessable += bool(text.strip())
            for hit in detector.find(text, path, context):
                if len(hits) >= 500:
                    return {"outcome": "MATCH_LIMIT", "hits": hits, "fields": count - 1}
                hits.append(hit)
    except (ValueError, RecursionError, csv.Error):
        return {"outcome": "MALFORMED", "hits": hits, "fields": count}
    return {"outcome": "FULL", "hits": hits, "fields": assessable}
