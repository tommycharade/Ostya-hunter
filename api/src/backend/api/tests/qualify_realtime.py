"""Isolated release qualification, run explicitly with pytest -s. Never reads customer data."""

import json
from datetime import UTC, datetime
from unittest.mock import Mock

import pytest
from api.realtime import catalog, qualification, reader, service, worker
from api.tests.realtime_register import REGIONS, synthesize
from api.tests.test_realtime import ACCOUNT, NOW, connection_for, identity


def fixture_reader(op, region, target, provided, expected):
    client = Mock()
    session = Mock()
    session.client.return_value = client
    prior = None
    service_name = catalog.OPERATIONS[op]["service"]
    if op in catalog.CHECKS:
        return session, prior, expected
    if op in ("EnableKey", "DisableKey"):
        client.describe_key.return_value = {"KeyMetadata": provided}
    elif op == "UpdateWebACL":
        client.get_web_acl.return_value = {"WebACL": provided}
    elif op == "PutRolePolicy":
        client.get_role_policy.return_value = provided
    elif service_name in {"s3", "s3-account"}:
        client.get_bucket_location.return_value = {"LocationConstraint": region}
        client.get_public_access_block.return_value = {
            "PublicAccessBlockConfiguration": dict.fromkeys(reader.FLAGS, True)
        }
    elif op.endswith("EbsEncryptionByDefault"):
        client.get_ebs_encryption_by_default.return_value = {
            "EbsEncryptionByDefault": True
        }
    elif op == "RunInstances":
        client.describe_instances.return_value = {
            "Reservations": [
                {"OwnerId": ACCOUNT, "Instances": [{"InstanceId": target}]}
            ]
        }
    elif op == "CreateVolume":
        client.describe_volumes.return_value = {
            "Volumes": [{"VolumeId": target, "Encrypted": True}]
        }
    elif service_name == "rds":
        client.describe_db_instances.return_value = {
            "DBInstances": [
                {"DBInstanceIdentifier": target, "PubliclyAccessible": False}
            ]
        }
    elif service_name == "iam":
        client.list_access_keys.return_value = {
            "IsTruncated": False,
            "AccessKeyMetadata": [],
        }
        for entity in ("user", "group", "role"):
            getattr(client, f"list_attached_{entity}_policies").return_value = {
                "IsTruncated": False,
                "AttachedPolicies": [],
            }
    elif service_name == "kms":
        client.describe_key.return_value = {
            "KeyMetadata": {
                "AWSAccountId": ACCOUNT,
                "Arn": f"arn:aws:kms:{region}:{ACCOUNT}:key/{target}",
                "KeyId": target,
                "KeyState": "Enabled",
            }
        }
    elif service_name == "cloudfront":
        client.get_distribution_config.return_value = {
            "DistributionConfig": {"Logging": {"Enabled": True}}
        }
    elif service_name == "cloudtrail":
        client.get_trail.return_value = {
            "Trail": {
                "HomeRegion": region,
                "TrailARN": f"arn:aws:cloudtrail:{region}:{ACCOUNT}:trail/{target}",
                "IsMultiRegionTrail": True,
            }
        }
        client.get_trail_status.return_value = {"IsLogging": True}
        client.get_event_selectors.return_value = {
            "EventSelectors": [
                {"IncludeManagementEvents": True, "ReadWriteType": "All"}
            ]
        }
    elif service_name == "config":
        client.describe_configuration_recorder_status.return_value = {
            "ConfigurationRecordersStatus": [{"name": target, "recording": False}]
        }
        expected = "FAIL"
    elif op.endswith("FlowLogs"):
        prior = {"flow": target, "vpc": "vpc-123"}
        client.describe_flow_logs.return_value = {
            "FlowLogs": [{"ResourceId": "vpc-123", "FlowLogStatus": "ACTIVE"}]
        }
    elif service_name == "ec2" and "SecurityGroup" in op:
        client.describe_security_groups.return_value = {
            "SecurityGroups": [
                {"GroupId": target, "OwnerId": ACCOUNT, "IpPermissions": []}
            ]
        }
    else:
        raise AssertionError(f"No scoped reader fixture for {op}")
    return session, prior, expected


@pytest.mark.django_db
def test_release_register(tenants_fixture, provider_factory, monkeypatch):
    c = connection_for(provider_factory, tenants_fixture[0])
    c = service.refresh(
        c,
        identity(),
        [{"RegionName": r, "OptInStatus": "opt-in-not-required"} for r in REGIONS],
        NOW - 300,
    )
    rows = []
    for region in REGIONS:
        for op in sorted(catalog.expected(region)):
            spec = catalog.OPERATIONS[op]
            queue, duplicate, proof, expected = synthesize(
                op, region, datetime.fromtimestamp(NOW - 60, UTC)
            )
            event = service.receive(c, region, "lookup", duplicate, NOW)
            assert event and event.decision == spec["decision"], (region, op)
            received = service.receive(c, region, "queue", queue, NOW)
            assert received.pk == event.pk and received.via_queue
            outcome = "ACTIVITY"
            if event.decision == "check":
                (target,) = event.targets
                session, prior, expected = fixture_reader(
                    op, region, target, proof, expected
                )
                with monkeypatch.context() as patch:
                    if op in catalog.CHECKS:
                        patch.setattr(
                            reader,
                            "observe",
                            lambda *_: {
                                **proof,
                                "account": ACCOUNT,
                                "target": target,
                                "prior_target": target,
                            },
                        )
                    outcome, evidence = worker.inspect(
                        session, c, event, target, spec, prior
                    )
                assert outcome == expected, (op, region, outcome, expected)
                assert service.complete(
                    c,
                    event.pk,
                    operation=op,
                    region=region,
                    targets=event.targets,
                    check=spec["check"],
                    version=spec["version"],
                    outcome=outcome,
                    now=NOW,
                    observation={target: evidence}
                    if op in catalog.CHECKS
                    else evidence,
                )
            rows.append([region, op, spec["version"], outcome])
    assert len(rows) == 615 and sum(row[-1] == "ACTIVITY" for row in rows) == 51
    document = {
        "format": 1,
        "register": catalog.REVISION,
        "implementation": qualification.implementation(),
        "regions": list(REGIONS),
        "results": rows,
    }
    document["digest"] = qualification.digest(document)
    assert len(qualification.validate(document)) == 615
    print("QUALIFIED_RESULT " + json.dumps(document, separators=(",", ":")))
