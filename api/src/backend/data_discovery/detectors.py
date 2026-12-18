"""Organisation-wide detectors. Only a scoped worker or editor may see a definition."""

import json
from uuid import uuid4

from api.models import DiscoveryDetector, fernet
from architecture_evidence.agent_access import record
from cryptography.fernet import InvalidToken
from data_discovery.custom import Rule
from rest_framework.exceptions import ValidationError

ENGINE = "rules-v1"


def test_rule(definition, samples):
    try:
        rule = Rule(definition)
    except (TypeError, ValueError):
        raise ValidationError("Check the pattern, terms and limits.") from None
    # Half-open Unicode code-point offsets into the caller's synthetic lines.
    # Never send matched text back to the browser.
    spans = [list(rule.find(sample, [])) for sample in samples]
    return {"counts": [len(row) for row in spans], "spans": spans}


def identity(item):
    return {
        "id": str(item.pk),
        "family": str(item.family),
        "revision": item.revision,
        "name": item.name,
        "classification": item.classification,
        "enabled": item.enabled,
    }


def definition(item):
    try:
        payload = json.loads(fernet.decrypt(bytes(item.sealed)))
        if (
            payload["tenant"] == str(item.tenant_id)
            and payload["version"] == identity(item)
            and payload["engine"] == ENGINE
        ):
            return payload["definition"]
    except (InvalidToken, KeyError, TypeError, ValueError):
        pass
    raise ValidationError("Detector definition unavailable.")


def resource(item, editor):
    attributes = identity(item)
    uid = attributes.pop("id")
    attributes["at"] = item.inserted_at.isoformat()
    if editor:
        attributes["definition"] = definition(item)
    return {"id": uid, "type": "discovery-detectors", "attributes": attributes}


def revisions(tenant):
    return DiscoveryDetector.objects.filter(tenant_id=tenant).order_by(
        "family", "-revision"
    )


def library(tenant, editor):
    rows = revisions(tenant)
    if not editor:
        rows = rows.distinct("family")
    return [resource(item, editor) for item in rows if editor or item.enabled]


def publish(tenant, actor, fields):
    # DiscoveryViewSet holds the tenant policy lock for all mutations.
    if fields["confirm"] is not True:
        raise ValidationError("Confirm this revision.")
    counts = test_rule(fields["definition"], fields["samples"])["counts"]
    if fields["enabled"] and (not any(counts) or 0 not in counts):
        raise ValidationError("Include both a matching and a non-matching example.")
    rows = revisions(tenant)
    family = uuid4()
    revision = 1
    previous = fields.get("previous")
    if previous:
        prior = rows.filter(pk=previous).first()
        if not prior or rows.filter(family=prior.family).first().pk != previous:
            raise ValidationError("Refresh before publishing a new revision.")
        family = prior.family
        revision = prior.revision + 1
    elif not fields["enabled"] or rows.filter(revision=1).count() >= 50:
        raise ValidationError(
            "Create an enabled detector within the organisation limit."
        )
    if rows.exclude(family=family).filter(name__iexact=fields["name"]).exists():
        raise ValidationError("Choose a unique detector name.")
    item = DiscoveryDetector(
        tenant_id=tenant,
        actor=actor,
        family=family,
        revision=revision,
        name=fields["name"],
        classification=fields["classification"],
        enabled=fields["enabled"],
    )
    item.sealed = fernet.encrypt(
        json.dumps(
            {
                "tenant": str(tenant),
                "version": identity(item),
                "engine": ENGINE,
                "definition": fields["definition"],
            }
        ).encode()
    )
    item.save(force_insert=True)
    record(tenant, actor, "platform", "discovery_detector_published")
    return resource(item, True)


def selected(tenant, ids, *, latest):
    if not ids:
        return []
    rows = revisions(tenant)
    items = list(rows.filter(pk__in=ids))
    families = {item.family for item in items}
    if (
        len(ids) > 8
        or len(families) != len(ids)
        or any(not item.enabled for item in items)
    ):
        raise ValidationError("Choose up to eight distinct enabled detectors.")
    heads = rows.filter(family__in=families).distinct("family")
    if any(not item.enabled or (latest and str(item.pk) not in ids) for item in heads):
        raise ValidationError("A detector changed. Refresh your selection.")
    return items


def snapshot(tenant, settings):
    ids = settings.get("detectors", [])
    if not ids:
        return {}
    items = selected(tenant, ids, latest=True)
    return {
        "detector_engine": ENGINE,
        "detector_labels": {
            "CUSTOM_"
            + item.pk.hex: f"{item.name} · v{item.revision} · {item.classification}"
            for item in items
        },
    }


def supported(policy):
    if not policy.settings.get("detectors"):
        return True
    if policy.settings.get("detector_engine") != ENGINE:
        return False
    try:
        selected(policy.tenant_id, policy.settings["detectors"], latest=False)
    except ValidationError:
        return False
    return True


def worker_config(run, message):
    if not run.policy_id or not run.policy.settings.get("detectors"):
        return {}
    policy = run.policy
    if (
        policy.tenant_id != run.tenant_id
        or policy.source_id != run.source_id
        or message.get("engine") != ENGINE
        or policy.settings.get("detector_engine") != ENGINE
    ):
        raise ValueError("Incompatible detector assignment.")
    items = selected(run.tenant_id, policy.settings["detectors"], latest=False)
    return {
        "custom": [
            {"entity": "CUSTOM_" + item.pk.hex, "definition": definition(item)}
            for item in items
        ]
    }
