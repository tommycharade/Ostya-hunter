"""Shared provisioning and live attestation contracts."""

from .catalog import OPERATIONS

STATE = "ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS"


def pattern():
    return {
        "detail-type": [
            "AWS API Call via CloudTrail",
            "AWS Console Sign In via CloudTrail",
        ],
        "detail": {
            "eventName": sorted(OPERATIONS),
            "eventSource": sorted({s["source"] for s in OPERATIONS.values()}),
        },
    }


def document(*statements):
    return {"Version": "2012-10-17", "Statement": list(statements)}


def trust(principal, binding):
    return document(
        {
            "Effect": "Allow",
            "Principal": {"AWS": principal},
            "Action": "sts:AssumeRole",
            "Condition": {"StringEquals": {"sts:ExternalId": binding}},
        }
    )


def reader(queue):
    return document(
        {
            "Effect": "Allow",
            "Resource": queue,
            "Action": [
                "sqs:GetQueueAttributes",
                "sqs:ReceiveMessage",
                "sqs:DeleteMessage",
                "sqs:ChangeMessageVisibility",
            ],
        }
    )


def policy(queue, rule, account, consumer):
    rules = document(
        {
            "Effect": "Allow",
            "Principal": {"Service": "events.amazonaws.com"},
            "Action": "sqs:SendMessage",
            "Resource": queue,
            "Condition": {
                "ArnEquals": {"aws:SourceArn": rule},
                "StringEquals": {"aws:SourceAccount": account},
            },
        },
        {
            "Effect": "Deny",
            "Principal": "*",
            "Action": "sqs:SendMessage",
            "Resource": queue,
            "Condition": {"ArnNotEquals": {"aws:SourceArn": rule}},
        },
        {
            "Effect": "Deny",
            "Principal": "*",
            "Action": "sqs:*",
            "Resource": queue,
            "Condition": {"Bool": {"aws:SecureTransport": "false"}},
        },
    )

    if consumer:
        rules["Statement"].append(
            {
                "Effect": "Deny",
                "Principal": "*",
                "Action": [
                    "sqs:ReceiveMessage",
                    "sqs:DeleteMessage",
                    "sqs:ChangeMessageVisibility",
                ],
                "Resource": queue,
                "Condition": {"ArnNotEquals": {"aws:PrincipalArn": consumer}},
            }
        )
    return rules
