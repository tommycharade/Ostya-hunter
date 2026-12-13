"""AgentCore HTTP worker for anonymous service-driver ranking."""

import http.client
import json
import os
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.exceptions import BotoCoreError
from botocore.session import get_session

REGION = "us-east-1"
HOST = f"bedrock-mantle.{REGION}.api.aws"
MODEL = "openai.gpt-6-luna"
PROJECT = re.compile(
    r"arn:aws:bedrock-mantle:us-east-1:\d{12}:project/(proj_[a-zA-Z0-9_-]{1,59})"
)
LIMIT = 48 * 1024
DIRECTIONS = {"increase", "decrease", "unchanged"}
AWS = get_session()


def validate_projection(payload):
    if (
        type(payload) is not dict
        or set(payload) != {"schema", "trend", "estimated", "drivers"}
        or type(payload["schema"]) is not int
        or payload["schema"] != 1
        or type(payload["trend"]) is not str
        or payload["trend"] not in DIRECTIONS
        or type(payload["estimated"]) is not bool
        or not isinstance(payload["drivers"], list)
        or not 1 <= len(payload["drivers"]) <= 5
    ):
        raise ValueError("Invalid driver projection")
    slots = []
    for row in payload["drivers"]:
        if (
            type(row) is not dict
            or set(row) != {"slot", "direction"}
            or type(row["slot"]) is not int
            or not 1 <= row["slot"] <= 5
            or type(row["direction"]) is not str
            or row["direction"] not in DIRECTIONS - {"unchanged"}
            or row["slot"] in slots
        ):
            raise ValueError("Invalid service driver")
        slots.append(row["slot"])
    return slots


def bedrock(path, project, payload=None):
    headers = {"host": HOST, "openai-project": project}
    if payload is not None:
        headers["content-type"] = "application/json"
    request = AWSRequest(
        method="POST" if payload is not None else "GET",
        url=f"https://{HOST}{path}",
        headers=headers,
        data=json.dumps(payload).encode() if payload is not None else None,
    )
    credentials = AWS.get_credentials()
    if credentials is None:
        raise ValueError("Missing model permissions")
    SigV4Auth(credentials.get_frozen_credentials(), "bedrock-mantle", REGION).add_auth(
        request
    )
    connection = http.client.HTTPSConnection(
        HOST, timeout=15 if payload is not None else 5
    )
    try:
        connection.request(request.method, path, request.data, dict(request.headers))
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError("Model route unavailable")
        raw = response.read(LIMIT + 1)
        if len(raw) > LIMIT:
            raise ValueError("Model response exceeds limit")
        return json.loads(raw)
    finally:
        connection.close()


def highlight(payload):
    slots = validate_projection(payload)
    project_arn = os.environ.get("OSTYA_COST_BEDROCK_PROJECT_ARN", "")
    match = PROJECT.fullmatch(project_arn)
    retention = os.environ.get("OSTYA_COST_BEDROCK_RETENTION", "none")
    if match is None or retention not in {"none", "default"}:
        raise ValueError("Model route is not configured")
    project_id = match[1]
    project = bedrock(f"/v1/organization/projects/{project_id}", project_id)
    eligible = bedrock(f"/v1/models/{MODEL}", project_id)
    if (
        project["id"] != project_id
        or project["arn"] != project_arn
        or project["status"] != "active"
        or project["data_retention"]["mode"] != retention
        or eligible["id"] != MODEL
        or eligible["status"] != "available"
        or eligible["data_retention"]["mode"] != retention
        or eligible["data_retention"]["source"] != "project"
        or retention not in eligible["data_retention"]["allowed_modes"]
    ):
        raise ValueError("Model project or retention is unavailable")
    response = bedrock(
        "/openai/v1/responses",
        project_id,
        {
            "model": MODEL,
            "store": False,
            "reasoning": {"effort": "low"},
            "max_output_tokens": 512,
            "instructions": (
                "Select up to three anonymous drivers that explain the account cost change. "
                "Slots are ordered by absolute change, largest first. Include the largest change, "
                "and consider an offset when it is one of the provided drivers. Return slot IDs only."
            ),
            "input": json.dumps(payload),
            "text": {
                "format": {
                    "type": "json_schema",
                    "name": "cost_driver_slots",
                    "strict": True,
                    "schema": {
                        "type": "object",
                        "additionalProperties": False,
                        "properties": {
                            "slots": {
                                "type": "array",
                                "items": {"type": "integer", "enum": slots},
                                "minItems": 1,
                                "maxItems": min(3, len(slots)),
                            }
                        },
                        "required": ["slots"],
                    },
                }
            },
        },
    )
    messages = [item for item in response["output"] if item["type"] == "message"]
    if response["status"] != "completed" or len(messages) != 1:
        raise ValueError("Model response did not complete")
    message = messages[0]
    content = message["content"]
    if (
        message["role"] != "assistant"
        or len(content) != 1
        or content[0]["type"] != "output_text"
    ):
        raise ValueError("Unexpected model output")
    selection = json.loads(content[0]["text"])
    drivers = selection["slots"]
    if (
        set(selection) != {"slots"}
        or not isinstance(drivers, list)
        or not 1 <= len(drivers) <= 3
        or not all(type(slot) is int and slot in slots for slot in drivers)
        or len(set(drivers)) != len(drivers)
        or slots[0] not in drivers
    ):
        raise ValueError("Model selected an invalid driver")
    return {
        "schema": 1,
        "slots": drivers,
        "usage": {
            key: response["usage"][key] for key in ("input_tokens", "output_tokens")
        },
    }


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(5)
        super().setup()

    def log_message(self, *_args):
        # Do not log request paths, response bodies, or conversation data.
        return

    def reply(self, status, payload):
        raw = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/ping":
            self.reply(200, {"status": "Healthy"})
        else:
            self.reply(404, {"error": "not_found"})

    def do_POST(self):
        if self.path != "/invocations":
            self.reply(404, {"error": "not_found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if (
                self.headers.get_content_type() != "application/json"
                or not 1 <= length <= 1024
            ):
                raise ValueError("Invalid request envelope")
            payload = json.loads(self.rfile.read(length))
            validate_projection(payload)
        except (OSError, ValueError):
            self.reply(400, {"error": "invalid_projection"})
            return
        try:
            result = highlight(payload)
        except (
            BotoCoreError,
            OSError,
            ValueError,
            KeyError,
            TypeError,
            http.client.HTTPException,
        ):
            self.reply(502, {"error": "model_unavailable"})
            return
        self.reply(200, result)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
