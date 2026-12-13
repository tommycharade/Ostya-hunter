"""Bind the reviewed customer template to exactly one inventory selection."""

import json
import re
from pathlib import Path
from string import Template

from rest_framework.exceptions import ValidationError


def parameters(terms):
    mode = terms["mode"]
    logs = mode == "logs"
    kms = terms["kms"]
    account, region = terms["account"], terms["region"]
    if (
        logs != (terms["kind"] == "logs")
        or (logs and (terms["selector"] or kms))
        or (mode == "version") != bool(terms["version"])
        or (not logs and not terms["selector"])
        or (
            kms
            and not re.fullmatch(f"arn:aws:kms:{region}:{account}:key/[a-f0-9-]+", kms)
        )
        or len(terms["selector"]) > 1024
    ):
        raise ValidationError("Select one folder, one versioned key or one log group.")
    return {
        "WorkerArn": terms["worker"],
        "ReaderName": terms["reader"],
        "ExternalId": terms["external"],
        "Account": account,
        "Region": region,
        "Mode": mode,
        "Bucket": "" if logs else terms["name"],
        "LogGroup": terms["name"] if logs else "",
        "Prefix": terms["selector"] if mode == "prefix" else "",
        "ObjectKey": terms["selector"] if mode == "version" else "",
        "Version": terms["version"],
        "KeyId": kms.removeprefix(f"arn:aws:kms:{region}:{account}:key/"),
    }


def template(terms):
    """Eliminate unused branches and all editable parameters before review."""
    doc = json.loads(Path(__file__).with_name("source.json").read_text())
    values = parameters(terms)
    for key, rule in doc.pop("Parameters").items():
        value = values[key]
        if not re.fullmatch(
            rule.get("AllowedPattern", ".*"), value
        ) or value not in rule.get("AllowedValues", [value]):
            raise ValidationError("Check the folder, object version and regional key.")
    flags = {
        "IsLogs": terms["mode"] == "logs",
        "IsVersion": terms["mode"] == "version",
        "HasKey": bool(terms["kms"]),
    }

    def render(item):
        if isinstance(item, list):
            return [out for child in item if (out := render(child)) is not None]
        if not isinstance(item, dict):
            return item
        if "Ref" in item:
            ref = item["Ref"]
            if ref.startswith("AWS::"):
                return None if ref == "AWS::NoValue" else item
            return values[ref]
        if "Fn::Sub" in item:
            return Template(item["Fn::Sub"]).substitute(values)
        if "Fn::If" in item:
            key, yes, no = item["Fn::If"]
            return render(yes if flags[key] else no)
        return {key: render(value) for key, value in item.items()}

    doc.pop("Rules")
    doc["Conditions"] = {"SelectedAccount": doc["Conditions"]["SelectedAccount"]}
    return json.dumps(render(doc), indent=2, sort_keys=True)
