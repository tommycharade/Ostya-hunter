from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from api.v1.agent_jobs import AgentJobCreateSerializer
from architecture_evidence import remediation_jobs, remediation_scope
from architecture_evidence.remediation_jobs import _completion, _verified_patch
from architecture_evidence.remediation_scope import (
    PROFILE,
    RemediationScopeError,
    digest_bytes,
    resolve_binding,
)

FIXTURE_ID = "00000000-0000-4000-8000-000000000001"


def test_patch_mode_accepts_only_the_cited_finding_scope():
    scope = {
        "design_id": FIXTURE_ID,
        "architecture_version_id": FIXTURE_ID,
        "finding_id": FIXTURE_ID,
    }
    payload = {
        "agent_key": "remediation_engineer",
        "mode": "patch_proposal",
        "scope": scope,
    }
    assert AgentJobCreateSerializer(data=payload).is_valid()
    assert not AgentJobCreateSerializer(data={**payload, "mode": "design"}).is_valid()
    assert not AgentJobCreateSerializer(
        data={**payload, "scope": {**scope, "apply": True}}
    ).is_valid()
    assert not AgentJobCreateSerializer(
        data={**payload, "scope": {**scope, "baseline_assessment_id": FIXTURE_ID}}
    ).is_valid()


def test_binding_rejects_a_different_patch_after_validation():
    candidate = "synthetic source"
    patch = "synthetic patch"
    scope = {
        "base_commit": "a" * 40,
        "source_sha256": "b" * 64,
        "finding_id": FIXTURE_ID,
        "repository": "ostya-lab/orders",
        "template_path": "infra/order-evidence.json",
        "logical_id": "OrdersBucket",
        "check_id": "s3_bucket_public_access",
    }
    job = SimpleNamespace(
        projection={"scope": scope}, source_refs={"review_id": FIXTURE_ID}
    )
    editor = {
        "candidate": candidate,
        "patch": patch,
        "patch_sha256": digest_bytes(patch.encode()),
        "proposal": {"candidate_sha256": digest_bytes(candidate.encode())},
    }
    verification = {
        "profile": PROFILE,
        "base_commit": scope["base_commit"],
        "source_sha256": scope["source_sha256"],
        "candidate_sha256": digest_bytes(candidate.encode()),
        "patch_sha256": editor["patch_sha256"],
        "checks": [
            "source-digest",
            "private-access-intent",
            "exact-json-change",
            "unrelated-source-bytes-preserved",
            "preserved-access-policy",
            "patch-digest",
        ],
    }
    workers = {"editor": {"exit_code": 0}, "validator": {"exit_code": 0}}
    assert _verified_patch(job, editor, verification, workers)["patch"] == patch
    with pytest.raises(ValueError, match="exact patch"):
        _verified_patch(job, {**editor, "patch": "changed"}, verification, workers)


def test_completion_is_bound_to_the_task_definition_and_image():
    config = SimpleNamespace(image_digest="sha256:" + "a" * 64, validator="validator:1")
    task = {
        "taskArn": "pilot-validator",
        "taskDefinitionArn": "validator:1",
        "containers": [
            {"name": "worker", "imageDigest": config.image_digest, "exitCode": 0}
        ],
    }
    assert _completion(task, config, "validator")["exit_code"] == 0
    assert (
        _completion({**task, "taskDefinitionArn": "validator:2"}, config, "validator")
        is None
    )


def test_registered_branch_must_still_point_at_the_approved_commit(monkeypatch):
    from architecture_evidence import repository_access

    approved = "a" * 40
    ref = "refs/heads/main"
    head = Mock(return_value=approved)

    def github(path, token, payload=None):
        if path == "/app/installations/11/access_tokens":
            assert payload == {
                "repository_ids": [22],
                "permissions": {"contents": "read"},
            }
            return {
                "repositories": [{"id": 22, "full_name": "ostya-lab/orders"}],
                "permissions": {"contents": "read"},
                "token": "fixture",
            }
        assert path == "/repos/ostya-lab/orders/git/ref/heads/main"
        assert token == "fixture"
        return {"object": {"sha": head()}}

    def current(tenant, binding_id):
        assert tenant == binding_id == FIXTURE_ID
        source = SimpleNamespace(
            installation_id=11, repository_id=22, binding=approved_source
        )
        repository_access.snapshot(source, head_only=True)

    monkeypatch.setattr(repository_access, "app_jwt", lambda: "app")
    monkeypatch.setattr(repository_access, "github", github)
    monkeypatch.setattr(repository_access, "current", current)
    review = SimpleNamespace(
        revision=SimpleNamespace(
            design_id=FIXTURE_ID,
            digest="revision",
            design=SimpleNamespace(source_digest="snapshot", source_scan_id=FIXTURE_ID),
        ),
        revision_digest="revision",
        snapshot_digest="snapshot",
        result={"threats": [{"evidence": [{"kind": "finding", "id": FIXTURE_ID}]}]},
    )
    manager = Mock()
    manager.select_related.return_value.filter.return_value.first.return_value = review
    findings = Mock()
    findings.filter.return_value.exists.return_value = True
    monkeypatch.setattr(remediation_scope.AgentJob, "objects", manager)
    monkeypatch.setattr(remediation_scope.Finding, "objects", findings)
    approved_source = {
        "design_id": FIXTURE_ID,
        "review_id": FIXTURE_ID,
        "source_ref": ref,
        "binding_id": FIXTURE_ID,
        "scope": {
            "revision_id": FIXTURE_ID,
            "snapshot_id": FIXTURE_ID,
            "finding_id": FIXTURE_ID,
            "finding_state": "FAIL",
            "resource_arn": "arn:aws:s3:::fixture-orders",
            "check_id": "s3_bucket_public_access",
            "repository": "ostya-lab/orders",
            "template_path": "template.json",
            "base_commit": approved,
        },
    }

    with pytest.raises(RemediationScopeError, match="mapping is unavailable"):
        resolve_binding(FIXTURE_ID, object(), {**approved_source, "binding_id": None})
    assert resolve_binding(FIXTURE_ID, object(), approved_source) is review
    head.return_value = "b" * 40
    with pytest.raises(RemediationScopeError, match="branch has moved") as refused:
        resolve_binding(FIXTURE_ID, object(), approved_source)
    assert refused.value.code == "stale-source-commit"


@pytest.mark.parametrize("phase", ["editor", "validator"])
def test_ambiguous_mapping_survives_worker_completion(monkeypatch, phase):
    update = Mock()
    monkeypatch.setattr(remediation_jobs, "_update", update)
    monkeypatch.setattr(
        remediation_jobs, "_completion", Mock(return_value={"phase": phase})
    )
    monkeypatch.setattr(
        remediation_jobs,
        "_artifact",
        Mock(
            return_value=(
                {"state": "needs_input", "reason": "ambiguous-mapping"},
                "version",
            )
        ),
    )

    remediation_jobs._finish(Mock(), Mock(), {}, phase, {})

    assert update.call_args.kwargs["state"] == "needs_input"
    assert update.call_args.kwargs["failure_code"] == "ambiguous-mapping"


def test_stale_commit_reason_survives_confirmed_task_stop(monkeypatch):
    update = Mock()
    monkeypatch.setattr(remediation_jobs, "_update", update)
    job = SimpleNamespace(failure_code="stale-source-commit")

    remediation_jobs._stop(job, Mock(), {})

    assert update.call_args.kwargs["state"] == "needs_input"
    assert update.call_args.kwargs["failure_code"] == "stale-source-commit"
