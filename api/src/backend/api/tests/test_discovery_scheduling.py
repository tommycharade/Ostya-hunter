# ruff: noqa: F811
"""Isolated signed timer and console handoff tests. No AWS or real credentials."""

import hmac
import json
import time
from datetime import timedelta
from unittest.mock import patch
from uuid import uuid4

import pytest
from api.models import DiscoveryEvent
from data_discovery import managed, scheduling
from django.urls import reverse
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .test_discovery_runtime import inventory, platform  # noqa: F401

pytestmark = pytest.mark.django_db


def test_console_return_is_never_activation(platform):
    p = platform
    p.register()
    assert p.post("handoff", runtime=p.doc["runtime"]).status_code in (400, 403)
    p.cycle()
    assert p.probe().status_code == 400
    start = p.post("handoff", runtime=p.doc["runtime"])
    assert start.status_code == 200 and "no-store" in start["Cache-Control"]
    info = start.json()["data"]["attributes"]
    assert "Parameters" not in json.loads(info["template"])
    assert "ContentRole" in json.loads(info["template"])["Outputs"]
    assert info["account"] == "222222222222" and info["region"] == "eu-west-2"
    expected = p.doc["parameters"]["ContentRole"]
    for ticket, arn in [
        (info["ticket"], expected.replace("222222222222", "333333333333")),
        ("bad", expected),
        (info["ticket"], expected + "other"),
    ]:
        assert p.post("complete", ticket=ticket, role=arn).status_code == 400
    with patch(
        "data_discovery.onboarding.timezone.now",
        return_value=timezone.now() + timedelta(minutes=21),
    ):
        managed.poll(p.tenant, p.uid)
        assert (
            p.post("complete", ticket=info["ticket"], role=expected).status_code == 400
        )
    p.cycle()
    for _ in range(2):
        assert (
            p.post("complete", ticket=info["ticket"], role=expected).status_code == 200
        )
    assert DiscoveryEvent.objects.filter(action="CONSOLE_RETURNED").count() == 1
    assert not p.source.enabled and not p.source.runs.exists()
    assert p.probe().status_code == 202
    p.sfn.start_execution.assert_not_called()


def tick(p, at, wrong=False):
    body = json.dumps(
        {"op": "schedule", "time": at.isoformat(), "arn": p.output["TimerArn"]}
    ).encode()
    stamp = str(int(time.time()))
    key = p.keys["worker_key" if wrong else "schedule_key"]
    signature = hmac.digest(key.encode(), stamp.encode() + b"." + body, "sha256").hex()
    return p.api.post(
        reverse("discovery-managed", kwargs={"binding": p.uid}),
        body,
        content_type="application/json",
        HTTP_DISCOVERY_TIME=stamp,
        HTTP_DISCOVERY_SIGNATURE=signature,
        HTTP_DISCOVERY_ROUTE=p.doc["parameters"]["CallbackRoute"],
    )


def request(p, frequency=1, **extra):
    return {
        "units": 2,
        "bytes": 1024,
        "seconds": 120,
        "hours": 1,
        "rule": "prohibit",
        "mode": "full",
        "frequency": frequency,
        "previous": None,
        "confirm_schedule": True,
        "runtime": p.doc["runtime"],
    } | extra


def setup(p, settings, enable=True):
    settings.DISCOVERY_MANAGED_SCHEDULING = enable
    p.prepare(timer=enable)
    p.register()
    p.cycle()
    p.handoff()
    source = p.source
    source.enabled = source.validated = True
    source.save()
    return source


def test_signed_timer_and_manual_scan_are_independent(platform, settings):
    p = platform
    setup(p, settings)
    key = str(uuid4())
    for _ in range(2):
        response = p.post("schedule", key=key, **request(p))
        assert response.status_code == 200, response.content
    source = p.source
    policy = source.policies.get()
    assert source.schedule == policy.pk and not source.runs.exists()
    assert p.post("schedule", **request(p, 24)).status_code == 400
    assert p.run().status_code == 202 and p.source.schedule == policy.pk
    at = scheduling.next_window(policy)
    with patch("django.utils.timezone.now", return_value=at + timedelta(seconds=8)):
        managed.poll(p.tenant, p.uid)
        assert tick(p, at, True).status_code == 403
        assert tick(p, at).status_code == 200
        assert tick(p, at).status_code == 200
    assert DiscoveryEvent.objects.get(occurrence=at).detail["outcome"] == "OVERLAP"


def test_signed_timer_replay_pause_resume_and_delay(platform, settings):
    p = platform
    setup(p, settings)
    response = p.post("schedule", **request(p, 24))
    assert response.status_code == 200, response.content
    original = p.source.policies.get()
    at = scheduling.next_window(original)
    assert at.hour == at.minute == 0
    with patch("django.utils.timezone.now", return_value=at + timedelta(seconds=2)):
        p.cycle()
        for _ in range(2):
            assert tick(p, at).status_code == 200
        job = p.source.runs.get()
        assert job.intent == "scheduled" and job.policy_id == original.id
        assert (
            p.post(
                "pause", previous=str(original.id), runtime=p.doc["runtime"]
            ).status_code
            == 200
        )
        assert p.source.schedule is None
        assert (
            p.post(
                "resume",
                previous=str(original.id),
                runtime=p.doc["runtime"],
                confirm_schedule=True,
            ).status_code
            == 200
        )
        assert p.source.schedule != original.pk
        assert tick(p, at).status_code == 200
        assert p.source.runs.count() == 1
        assert (
            p.post(
                "pause", previous=str(original.id), runtime=p.doc["runtime"]
            ).status_code
            == 400
        )
    assert DiscoveryEvent.objects.get(occurrence=at).detail["outcome"] == "QUEUED"


def test_fail_closed_and_missed_windows(platform, settings):
    p = platform
    setup(p, settings)
    for change in (
        {"confirm_schedule": False},
        {"frequency": 0},
        {"runtime": str(uuid4())},
        {"until": timezone.now().isoformat()},
    ):
        assert p.post("schedule", **(request(p) | change)).status_code == 400
    assert p.post("schedule", **request(p)).status_code == 200
    policy = p.source.policies.get()
    at = scheduling.next_window(policy)
    with patch("django.utils.timezone.now", return_value=at + timedelta(minutes=20)):
        managed.poll(p.tenant, p.uid)
        assert tick(p, at).status_code == 200
        assert DiscoveryEvent.objects.get(occurrence=at).detail["outcome"] == "MISSED"
        assert not p.source.runs.exists()
    p.scheduler.get_schedule.return_value["State"] = "DISABLED"
    with pytest.raises(ValidationError):
        p.cycle()
    assert not p.source.enabled and p.source.schedule is None
    assert (
        DiscoveryEvent.objects.get(action="SCHEDULE_CLOSED").detail["reason"]
        == "RUNTIME_UNAVAILABLE"
    )


def test_disabled_timer(platform, settings):
    p = platform
    setup(p, settings, False)
    assert p.post("schedule", **request(p)).status_code == 400
    assert not p.source.schedule
    assert not p.source.runs.exists()


@pytest.mark.parametrize("outcome", ["BUDGET", "PAUSED", "DENIED", "STALE"])
def test_skipped_slots_are_final(platform, settings, monkeypatch, outcome):
    p = platform
    setup(p, settings)
    assert p.post("schedule", **request(p)).status_code == 200
    policy = p.source.policies.get()
    at = scheduling.next_window(policy)
    if outcome == "BUDGET":
        assert p.run().status_code == 202
        p.source.runs.update(state="COMPLETED", finished=timezone.now())
        monkeypatch.setenv(
            "DISCOVERY_TENANT_CONTROLS", json.dumps({str(p.tenant): {"runs": 1}})
        )
    if outcome == "PAUSED":
        assert (
            p.post(
                "pause", previous=str(policy.id), runtime=p.doc["runtime"]
            ).status_code
            == 200
        )
    with patch("django.utils.timezone.now", return_value=at + timedelta(seconds=9)):
        managed.poll(p.tenant, p.uid)
        if outcome == "STALE":
            assert (
                p.post("schedule", **request(p, previous=str(policy.id))).status_code
                == 200
            )
        with patch(
            "data_discovery.scheduling.may_manage_scan",
            return_value=outcome != "DENIED",
        ):
            assert tick(p, at).status_code == 200
        assert tick(p, at).status_code == 200
        assert not p.source.runs.filter(intent="scheduled").exists()
        assert DiscoveryEvent.objects.get(occurrence=at).detail["outcome"] == outcome


def test_schedule_limit_and_timer_integrity(platform, settings):
    p = platform
    with pytest.raises(ValidationError):
        p.prepare(timer=True)
    setup(p, settings)
    assert p.post("schedule", **request(p, units=1000)).status_code == 400
    assert not p.source.policies.exists()
    assert p.post("schedule", **request(p)).status_code == 200
    at = scheduling.next_window(p.source.policies.get())
    with patch("django.utils.timezone.now", return_value=at + timedelta(seconds=9)):
        managed.poll(p.tenant, p.uid)
        assert tick(p, at + timedelta(seconds=1)).status_code == 403
        assert tick(p, at + timedelta(hours=1)).status_code == 403
    assert not p.source.runs.exists()
    timer = p.scheduler.get_schedule.return_value
    for item, values in [
        (timer, {"ScheduleExpressionTimezone": "Europe/London"}),
        (
            timer["Target"],
            {"Arn": p.output["TimerTargetArn"].replace("111111111111", "333333333333")},
        ),
        (timer["Target"], {"Input": "{}"}),
    ]:
        with patch.dict(item, values), pytest.raises(ValidationError):
            managed.poll(p.tenant, p.uid)


def test_timer_adapter_delivers_only_the_signed_occurrence(
    platform, settings, tmp_path, monkeypatch
):
    """Run the pinned inline Lambda with a fake secret and in-process HTTPS transport."""
    import hashlib
    import runpy

    from data_discovery.onboarding import encode

    p = platform
    setup(p, settings)
    assert p.post("schedule", **request(p)).status_code == 200
    at = scheduling.next_window(p.source.policies.get())
    assert hashlib.sha256(encode(p.template)).hexdigest() == managed.TEMPLATE_SHA256
    resources = p.template["Resources"]
    code = tmp_path / "index.py"
    code.write_text(resources["Tick"]["Properties"]["Code"]["ZipFile"])
    handler = runpy.run_path(str(code))["handler"]
    event = json.loads(
        resources["Timer"]["Properties"]["Target"]["Input"]
        .replace("<aws.scheduler.schedule-arn>", p.output["TimerArn"])
        .replace("<aws.scheduler.scheduled-time>", at.strftime("%Y-%m-%dT%H:%M:%SZ"))
    )
    params = p.doc["parameters"]
    path = reverse("discovery-managed", kwargs={"binding": p.uid})
    for key, name in (
        ("ROUTE", "CallbackRoute"),
        ("VERSION", "ScheduleVersion"),
        ("SECRET", "ScheduleSecret"),
    ):
        monkeypatch.setenv(key, params[name])
    monkeypatch.setenv("URL", params["ApiOrigin"] + path)

    with (
        patch("boto3.client") as client,
        patch("http.client.HTTPSConnection") as https,
        patch("django.utils.timezone.now", return_value=at + timedelta(seconds=2)),
    ):
        managed.poll(p.tenant, p.uid)
        secret = client.return_value.get_secret_value
        secret.return_value = {"SecretString": p.keys["schedule_key"]}
        conn = https.return_value

        def deliver(method, url, body, headers):
            assert method == "POST" and url == path
            assert set(json.loads(body)) == {"op", "arn", "time"}
            response = p.api.post(
                path,
                body,
                content_type=headers["Content-Type"],
                HTTP_DISCOVERY_TIME=headers["Discovery-Time"],
                HTTP_DISCOVERY_SIGNATURE=headers["Discovery-Signature"],
                HTTP_DISCOVERY_ROUTE=headers["Discovery-Route"],
            )
            conn.getresponse.return_value.status = response.status_code

        conn.request.side_effect = deliver
        assert handler(event, None) == 200
        client.assert_called_once_with("secretsmanager")
        secret.assert_called_once_with(
            SecretId=params["ScheduleSecret"], VersionId=params["ScheduleVersion"]
        )
        https.assert_called_once_with("fixture.invalid", timeout=8)
        assert handler(event, None) == 200
        secret.return_value = {"SecretString": p.keys["worker_key"]}
        with pytest.raises(RuntimeError, match="Schedule callback rejected"):
            handler(event, None)
        assert conn.close.call_count == 3
    assert p.source.runs.count() == 1


def test_runtime_rotation_invalidates_console_ticket_and_paused_schedule(
    platform, settings
):
    p = platform
    setup(p, settings)
    old = p.post("handoff", runtime=p.doc["runtime"]).json()["data"]["attributes"]
    assert p.post("schedule", **request(p)).status_code == 200
    policy = str(p.source.schedule)
    assert p.post("pause", previous=policy, runtime=p.doc["runtime"]).status_code == 200
    p.prepare(timer=True)
    p.register()
    p.cycle()
    assert not p.source.schedule and not p.source.paused_policy
    assert (
        p.post(
            "complete", ticket=old["ticket"], role=p.doc["parameters"]["ContentRole"]
        ).status_code
        == 400
    )
    assert p.probe().status_code == 400
    assert (
        p.post(
            "resume", previous=policy, runtime=p.doc["runtime"], confirm_schedule=True
        ).status_code
        == 400
    )
    p.handoff()
    assert p.probe().status_code == 202


def test_custom_schedule_pins_approved_version(platform, settings):
    from api.tests.test_discovery_detectors import ATTRS, SAMPLES, call

    p = platform
    source = setup(p, settings)
    saved = call(p.api, "publish-detector", **ATTRS, samples=SAMPLES, confirm=True)
    assert saved.status_code == 201, saved.content
    ref = saved.json()["data"]["id"]
    key = str(uuid4())
    assert p.post("schedule", key=key, **request(p, detectors=[ref])).status_code == 200
    assert p.post("schedule", key=key, **request(p)).status_code == 400
    source.refresh_from_db()
    original = source.policies.get(pk=source.schedule)
    assert original.settings["detectors"] == [ref]
    assert (
        p.post("pause", previous=str(original.pk), runtime=p.doc["runtime"]).status_code
        == 200
    )
    assert (
        p.post(
            "resume",
            previous=str(original.pk),
            runtime=p.doc["runtime"],
            confirm_schedule=True,
        ).status_code
        == 200
    )
    source.refresh_from_db()
    assert source.policies.get(pk=source.schedule).settings["detectors"] == [ref]
    resumed = source.policies.get(pk=source.schedule)
    disabled_rule = dict(ATTRS, enabled=False, previous=ref)
    assert (
        call(
            p.api, "publish-detector", **disabled_rule, samples=SAMPLES, confirm=True
        ).status_code
        == 201
    )
    at = scheduling.next_window(resumed)
    with patch("django.utils.timezone.now", return_value=at + timedelta(seconds=8)):
        managed.poll(p.tenant, p.uid)
        assert tick(p, at).status_code == 200
        assert tick(p, at).status_code == 200
    assert not source.runs.filter(intent="scheduled").exists()
    assert DiscoveryEvent.objects.get(occurrence=at).detail["outcome"] == "STALE"
