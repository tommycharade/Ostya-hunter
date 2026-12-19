"""Read approved Supabase Postgres columns. Only aggregates leave this worker."""

import hashlib
import hmac
import json
import logging
import os
import re
import time
from collections import Counter
from pathlib import Path
from uuid import UUID

import psycopg
import requests
from psycopg import sql
from scanner import PROFILE
from scanner.detector import Detector
from scanner.extract import inspect


def inspect_rows(rows, columns, detector, units, budget, deadline=None):
    counts = {c: {"inspected": 0, "matched": 0, "matches": Counter()} for c in columns}
    report = {"selected": 0, "bytes": 0, "reason": "END", "columns": counts}
    for row in rows:
        if report["selected"] >= units:
            report["reason"] = "UNIT_LIMIT"
            break
        if deadline and time.monotonic() >= deadline:
            report["reason"] = "TIME_LIMIT"
            break
        raw = json.dumps(
            dict(zip(columns, row, strict=True)), ensure_ascii=False
        ).encode()
        if len(raw) + report["bytes"] > budget:
            report["reason"] = "BYTE_LIMIT"
            break
        result = inspect(raw, "json", detector)
        if result["outcome"] != "FULL":
            report["reason"] = result["outcome"]
            break
        report["bytes"] += len(raw)
        report["selected"] += 1
        for name, value in zip(columns, row, strict=True):
            if value is not None and value.strip():
                counts[name]["inspected"] += 1
        matched = set()
        for hit in result["hits"]:
            name = columns[hit["position"][1]]
            counts[name]["matches"][hit["entity"]] += 1
            matched.add(name)
        for name in matched:
            counts[name]["matched"] += 1
    return report


def read_table(conn, target, job, detector, check=None):
    """One bounded, read-only snapshot, including the extra row for truncation."""
    conn.read_only = True
    conn.execute("SET LOCAL statement_timeout = '10s'")
    conn.execute("SET LOCAL lock_timeout = '2s'")
    conn.execute("SET LOCAL search_path = pg_catalog")
    conn.execute("SET LOCAL row_security = on")
    role = conn.execute(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user"
    ).fetchone()
    if not role or any(role):
        raise ValueError("Use a dedicated reader")
    table = sql.Identifier(target["schema"], target["table"])
    cols = target["columns"]
    # Bound a returned value before detoasting it into client memory. Never inspect
    # a truncated string as a complete value. Only text representations are used.
    selection = sql.SQL(", ").join(
        sql.SQL("left({}::text, 65537)").format(sql.Identifier(c)) for c in cols
    )
    probe = job["intent"] == "validate"
    limit = 0 if probe else min(job["units"], 1000) + 1
    query = sql.SQL("SELECT {} FROM {} LIMIT %s").format(selection, table)
    started = time.monotonic()
    with conn.cursor(name="hunter_discovery") as cursor:
        cursor.itersize = 1
        cursor.execute(query, (limit,))
        if probe:
            cursor.fetchone()
            return {"reason": "ACCESS_OK"}

        def values():
            next_check = started + 5
            for row in cursor:
                if check and time.monotonic() >= next_check:
                    if check().get("stop"):
                        raise ValueError("Cancelled")
                    next_check = time.monotonic() + 5
                if any(value and len(value) > 65536 for value in row):
                    raise ValueError("Column value exceeds limit")
                yield row

        return inspect_rows(
            values(),
            cols,
            detector,
            limit - 1,
            min(job["bytes"], 16777216),
            started + job["seconds"] - 5,
        )


def connect(config):
    ref = config["project"]
    if not re.fullmatch("[a-z0-9]{20}", ref):
        raise ValueError("Invalid project")
    return psycopg.connect(
        host=f"db.{ref}.supabase.co",
        port=5432,
        dbname="postgres",
        user=config["reader"],
        password=Path(config["password_file"]).read_text().rstrip("\n"),
        sslmode="verify-full",
        sslrootcert=config["ca_file"],
        connect_timeout=8,
        application_name="hunter_discovery",
    )


def process(config, detector):
    uid = str(UUID(config["binding"]))
    url = config["api"].rstrip("/") + "/internal/data-discovery/" + uid
    if not url.startswith("https://"):
        raise ValueError("HTTPS required")
    target = {k: config[k] for k in ("project", "schema", "table", "columns")}

    def send(op, **kw):
        stamp = str(int(time.time()))
        raw = json.dumps(
            dict(
                op=op,
                engine="rules-v1",
                binding=uid,
                profile=PROFILE,
                target=target,
                **kw,
            )
        ).encode()
        signature = hmac.digest(
            config["worker_key"].encode(), stamp.encode() + b"." + raw, hashlib.sha256
        ).hex()
        response = requests.post(
            url,
            data=raw,
            timeout=10,
            allow_redirects=False,
            headers={
                "Content-Type": "application/json",
                "Discovery-Time": stamp,
                "Discovery-Signature": signature,
            },
        )
        if response.status_code != 200:
            raise ValueError("Job unavailable")
        return response.json()

    job = send("poll")
    if not job:
        return
    ids = {"attempt": job["attempt"], "run": job["run"]}
    try:
        if job.get("custom"):
            detector = detector.with_custom(job["custom"])
        with connect(config) as conn:
            result = read_table(
                conn, target, job, detector, lambda: send("check", **ids)
            )
    except Exception:
        # Database errors may contain SQL, credentials or customer values.
        result = {"reason": "READ_ERROR"}
    send("submit", result=result, **ids)


def main():
    logging.disable(logging.CRITICAL)
    detector = Detector()
    while True:
        for config in json.loads(Path(os.environ["SUPABASE_WORKER_FILE"]).read_text()):
            try:
                process(config, detector)
            except Exception:
                print(
                    "Supabase poll failed. Check worker settings and API connectivity.",
                    flush=True,
                )
        time.sleep(10)


if __name__ == "__main__":
    main()
