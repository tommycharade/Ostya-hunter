"""Render both regional feed definitions from the same operation and trust policies."""

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / "api/src/backend"))
from api.realtime.contracts import STATE, pattern, reader, policy, trust  # noqa: E402

PARAMS = {
    "Binding": "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
    "ReaderPrincipal": "arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_/-]+",
    "ExternalId": "[A-Za-z0-9_-]{32,96}",
}


def cfn():
    def ref(name):
        return {"Ref": name}

    def arn(name):
        return {"Fn::GetAtt": [name, "Arn"]}

    def res(kind, props, why, must):
        return {
            "Type": "AWS::" + kind,
            "Properties": props,
            "Metadata": {
                "com.aws.cloudformation.Context": {"why": why, "must": [must]}
            },
        }

    def name(suffix):
        return {"Fn::Sub": "ostya-${Binding}-" + suffix}

    binding = ref("Binding")
    tags = [{"Key": "OstyaBinding", "Value": binding}]
    base = {"SqsManagedSseEnabled": True, "Tags": tags}
    resources = {
        "Dead": res(
            "SQS::Queue",
            {
                **base,
                "QueueName": name("dead"),
                "MessageRetentionPeriod": 1209600,
                "RedriveAllowPolicy": {
                    "redrivePermission": "byQueue",
                    "sourceQueueArns": [
                        {
                            "Fn::Sub": "arn:${AWS::Partition}:sqs:${AWS::Region}:${AWS::AccountId}:ostya-${Binding}-events"
                        }
                    ],
                },
            },
            "Isolate delivery and processing failures",
            "Only the bound queue may redrive here. Replay needs operator approval.",
        ),
        "Feed": res(
            "SQS::Queue",
            {
                **base,
                "QueueName": name("events"),
                "MessageRetentionPeriod": 345600,
                "VisibilityTimeout": 90,
                "ReceiveMessageWaitTimeSeconds": 10,
                "RedrivePolicy": {
                    "deadLetterTargetArn": arn("Dead"),
                    "maxReceiveCount": 5,
                },
            },
            "Buffer management activity",
            "Use encryption and a scoped dead-letter queue.",
        ),
        "Rule": res(
            "Events::Rule",
            {
                "Name": name("events"),
                "State": STATE,
                "EventPattern": pattern(),
                "Targets": [
                    {
                        "Id": "feed",
                        "Arn": arn("Feed"),
                        "DeadLetterConfig": {"Arn": arn("Dead")},
                    }
                ],
            },
            "Observe registered CloudTrail activity",
            "Do not target a remediation function.",
        ),
        "Reader": res(
            "IAM::Role",
            {
                "Tags": tags,
                "AssumeRolePolicyDocument": trust(
                    ref("ReaderPrincipal"), ref("ExternalId")
                ),
                "Policies": [
                    {"PolicyName": "ReadFeed", "PolicyDocument": reader(arn("Feed"))}
                ],
            },
            "Separate intake from cloud resource reads",
            "Trust only the configured principal and external ID. Use a generated role name.",
        ),
    }
    # EventBridge can deliver immediately. Bind both policies to the known
    # rule ARN without creating a reverse dependency on the enabled rule.
    rule_arn = {
        "Fn::Sub": "arn:${AWS::Partition}:events:${AWS::Region}:${AWS::AccountId}:rule/ostya-${Binding}-events"
    }
    resources["Rule"]["DependsOn"] = ["FeedPolicy", "DeadPolicy"]
    for q in ["Dead", "Feed"]:
        resources[q + "Policy"] = res(
            "SQS::QueuePolicy",
            {
                "Queues": [ref(q)],
                "PolicyDocument": policy(
                    arn(q),
                    rule_arn,
                    ref("AWS::AccountId"),
                    arn("Reader") if q == "Feed" else None,
                ),
            },
            "Bind the EventBridge sender",
            "Require HTTPS and the source rule and account.",
        )
    return {
        "AWSTemplateFormatVersion": "2010-09-09",
        "Description": "Ostya monitor-only regional event feed. Install once per binding in every enabled region. A management trail is required. Drain or export both queues before explicit stack deletion.",
        "Parameters": {
            key: {"Type": "String", "AllowedPattern": regex}
            for key, regex in PARAMS.items()
        },
        "Resources": resources,
        "Outputs": {
            "QueueUrl": {"Value": ref("Feed")},
            "ReaderArn": {"Value": arn("Reader")},
            "ReaderId": {"Value": {"Fn::GetAtt": ["Reader", "RoleId"]}},
            "RuleArn": {"Value": arn("Rule")},
            "DeadArn": {"Value": arn("Dead")},
        },
    }


def tf():
    variables = {}
    for key, regex in PARAMS.items():
        variables[key] = {
            "type": "string",
            "validation": [
                {
                    "condition": '${can(regex("^' + regex + '$", var.' + key + "))}",
                    "error_message": "Invalid " + key + ".",
                }
            ],
        }
    binding = "${var.Binding}"
    rule = "${aws_cloudwatch_event_rule.feed.arn}"
    acct = "${data.aws_caller_identity.current.account_id}"
    prefix = "ostya-" + binding + "-"
    base = {"sqs_managed_sse_enabled": True, "tags": {"OstyaBinding": binding}}
    q = {k: "${aws_sqs_queue." + k + ".arn}" for k in ["feed", "dead"]}

    def compact(d):
        return json.dumps(d, separators=(",", ":"))

    return {
        "terraform": {
            "required_version": ">= 1.5",
            "required_providers": {
                "aws": {"source": "hashicorp/aws", "version": "~> 5.83"}
            },
        },
        "data": {"aws_caller_identity": {"current": {}}},
        "variable": variables,
        "resource": {
            "aws_sqs_queue": {
                "dead": {
                    **base,
                    "name": prefix + "dead",
                    "message_retention_seconds": 1209600,
                },
                "feed": {
                    **base,
                    "name": prefix + "events",
                    "message_retention_seconds": 345600,
                    "visibility_timeout_seconds": 90,
                    "receive_wait_time_seconds": 10,
                    "redrive_policy": compact(
                        {"deadLetterTargetArn": q["dead"], "maxReceiveCount": 5}
                    ),
                },
            },
            "aws_sqs_queue_redrive_allow_policy": {
                "dead": {
                    "queue_url": "${aws_sqs_queue.dead.url}",
                    "redrive_allow_policy": compact(
                        {"redrivePermission": "byQueue", "sourceQueueArns": [q["feed"]]}
                    ),
                }
            },
            "aws_cloudwatch_event_rule": {
                "feed": {
                    "name": prefix + "events",
                    "event_pattern": compact(pattern()),
                    "state": STATE,
                }
            },
            "aws_cloudwatch_event_target": {
                "feed": {
                    "rule": "${aws_cloudwatch_event_rule.feed.name}",
                    "target_id": "feed",
                    "arn": q["feed"],
                    "dead_letter_config": [{"arn": q["dead"]}],
                    "depends_on": [
                        "aws_sqs_queue_policy.feed",
                        "aws_sqs_queue_policy.dead",
                    ],
                }
            },
            "aws_sqs_queue_policy": {
                k: {
                    "queue_url": "${aws_sqs_queue." + k + ".url}",
                    "policy": compact(
                        policy(
                            q[k],
                            rule,
                            acct,
                            "${aws_iam_role.reader.arn}" if k == "feed" else None,
                        )
                    ),
                }
                for k in q
            },
            "aws_iam_role": {
                "reader": {
                    "name_prefix": prefix,
                    "assume_role_policy": compact(
                        trust("${var.ReaderPrincipal}", "${var.ExternalId}")
                    ),
                    "tags": base["tags"],
                }
            },
            "aws_iam_role_policy": {
                "reader": {
                    "role": "${aws_iam_role.reader.id}",
                    "name": "ReadFeed",
                    "policy": compact(reader(q["feed"])),
                }
            },
        },
        "output": {
            k: {"value": v}
            for k, v in {
                "QueueUrl": "${aws_sqs_queue.feed.url}",
                "ReaderArn": "${aws_iam_role.reader.arn}",
                "ReaderId": "${aws_iam_role.reader.unique_id}",
                "RuleArn": rule,
                "DeadArn": q["dead"],
            }.items()
        },
    }


if __name__ == "__main__":
    for filename, data in [("feed.json", cfn()), ("main.tf.json", tf())]:
        (HERE / filename).write_text(json.dumps(data, indent=2) + "\n")
