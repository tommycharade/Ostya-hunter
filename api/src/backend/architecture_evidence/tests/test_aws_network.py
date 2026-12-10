from unittest.mock import Mock

from architecture_evidence.aws_network import capture_aws_network
from botocore.exceptions import ClientError

SCAN = "00000000-0000-4000-a000-000000000001"
CONNECTION = "00000000-0000-4000-a000-000000000002"
REGION = "eu-west-2"


def aws_session(account, suffix, *, deny_subnets=False):
    api = Mock()
    response = {
        "describe_vpcs": [
            {
                "Vpcs": [
                    {
                        "VpcId": f"vpc-{suffix}",
                        "OwnerId": account,
                        "Tags": [{"Key": "example", "Value": "never-export-this"}],
                    }
                ]
            }
        ],
        "describe_subnets": [
            {
                "Subnets": [
                    {
                        "SubnetId": f"subnet-{suffix}",
                        "VpcId": f"vpc-{suffix}",
                        "OwnerId": account,
                        "AvailabilityZone": f"{REGION}a",
                    }
                ]
            }
        ],
    }

    def paginate(operation):
        paginator = Mock()
        if deny_subnets and operation == "describe_subnets":
            paginator.paginate.side_effect = ClientError(
                {"Error": {"Code": "UnauthorizedOperation"}}, "DescribeSubnets"
            )
        else:
            paginator.paginate.return_value = iter(response[operation])
        return paginator

    api.get_paginator.side_effect = paginate
    return Mock(client=Mock(return_value=api))


def test_capture_uses_only_the_supplied_session_and_records_placement():
    account = "000000000000"
    session = aws_session(account, "one")
    first = capture_aws_network(session, SCAN, CONNECTION, account, [REGION])
    second = capture_aws_network(session, SCAN, CONNECTION, account, [REGION])
    assert first["resources"] == second["resources"]
    assert first["relationships"] == second["relationships"]
    assert "never-export-this" not in str(first)
    assert session.client.call_args.kwargs["region_name"] == REGION
    vpc = next(node for node in first["resources"] if node["kind"] == "vpc")
    subnet = next(node for node in first["resources"] if node["kind"] == "subnet")
    assert subnet["placement"]["vpc"] == vpc["id"]
    assert first["relationships"][0]["source"] == subnet["id"]

    other_account = "000000000001"
    scoped = capture_aws_network(
        aws_session(other_account, "two", deny_subnets=True),
        SCAN,
        CONNECTION,
        other_account,
        [REGION],
        checks=["ec2_instance_public_ip"],
    )
    assert scoped["source"]["mode"] == "scoped"
    assert scoped["coverage"][1]["status"] == "denied"
    assert len(scoped["resources"]) == 1
    assert scoped["resources"][0]["accountId"] == other_account
    assert all("one" not in node["nativeId"] for node in scoped["resources"])


def test_resource_scoped_scan_records_skipped_reads_without_listing_the_account():
    session = aws_session("000000000000", "one")
    snapshot = capture_aws_network(
        session,
        SCAN,
        CONNECTION,
        "000000000000",
        [REGION],
        resource_scoped=True,
    )
    session.client.assert_not_called()
    assert {item["status"] for item in snapshot["coverage"]} == {"skipped"}
    assert snapshot["resources"] == []
