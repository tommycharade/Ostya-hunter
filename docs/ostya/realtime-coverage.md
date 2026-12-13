# Realtime coverage on AWS

> **Current status** · [Updated operation register and live acceptance](realtime-register-update.md). Earlier figures on this page are historical.

Open **Realtime** under Security in Ostya-hunter. The signed-in view shows each visible, connected AWS provider and its last successful inventory. Expand a region to inspect feed failures, history lag, unresolved intervals and each missing operation. An empty provider list means this user has no visible connected AWS accounts. It makes no claim about the rest of the organisation.

**The p1 pilot is Degraded.** See the [initial inventory](realtime-coverage-verification.md), [live delivery and recovery report](realtime-coverage-live.md) and [revised operation register](realtime-coverage-followup.md) for the evidence behind this status. Leave account activation off while any required region or service is unproved.

## Decision rules

| State | Meaning |
| --- | --- |
| Pending | A provider awaits its first inventory, or an enabled region has just entered the inventory and awaits observation. |
| Degraded | Discovery failed or is stale, a feed cannot be verified, recovery is incomplete, or a required mapping lacks current evidence. |
| Ready | Every enabled region and registered global location has a healthy feed and all required classifications and outcomes are current. |

The account must pass as a whole. A regional success cannot override another region's failure. Inventory and receipt validity are 24 hours, and feed observations expire after 15 minutes. These are initial operating thresholds. Check the refresh time after reopening the page. Scan preferences never narrow this inventory.

The authoritative [operation register](../../api/src/backend/api/realtime/catalog.py) defines the source, location, target paths, decision, candidate Prowler check, contract version, rationale, team and review date. The registry hash changes with mapping semantics. Check contract version 1 describes the outcome interface. It is independent of the Prowler package version.

| Global scope | Required event locations in the commercial partition |
| --- | --- |
| IAM, Organizations, CloudFront, Route 53 and CloudFront-scoped WAF | us-east-1 |
| Console sign-in, STS sessions and S3 account controls | Every enabled region, including us-east-1 |

These are conservative monitoring requirements for the defined register. The pilot does not establish coverage for every AWS service or API. Some [console sign-in events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-event-reference-aws-console-sign-in-events.html) appear outside the user's usual region. Review newly observed global activity before extending the register. An unclassified global change detected in history blocks the account. Other AWS partitions require a separate trust and location review.

A role assumption, federation session or login only qualifies under an approved activity policy. A resource change must have a validated queue receipt, attribution to this connection and the matching target set, check, contract version, execution time and PASS or FAIL. Both outcomes prove execution. A FAIL still needs security review. Denied, ambiguous, unsupported and lookup-only records cannot satisfy this gate. Unsupported operations block readiness. No production exception or activity approval was granted by this pilot.

## Scoped evidence

Use the check version in the current register when calling `service.complete`. For EnableKey and DisableKey, pass the exact `DescribeKey` response's `KeyMetadata` as `observation`. For UpdateWebACL, pass the CloudFront `GetWebACL` response's `WebACL`. For PutRolePolicy, pass the decoded `GetRolePolicy` response with `Account` from the independently verified reader identity. Keep these observations in memory only. The trusted worker must perform each read against the original provider and resource before submission. The collector does not grant itself resource-read permissions or schedule these checks.

For activity classification, configure `policy.activity` only after explicit owner approval. Supply a JSON array of the approved operation names. A malformed list or any unrecognised name invalidates the entire list. Missing or contradictory session evidence cannot qualify. After an inventory, policy or mapping change, collect fresh proofs under the current register.

## Operator onboarding

1. Verify the provider belongs to the intended organisation and is connected. Use a fresh UUIDv4 per connection and an independently generated, unique 32–96 character external ID using letters, digits, underscore or hyphen. Keep the manifest outside the repository. The worker's AWS principal should assume only the approved role ARNs. Never put long-lived AWS keys in the application or UI.
2. Check customer trail coverage, global events and read/write management selectors across every enabled region. Confirm trail logging, ingestion and delivery in each location. Review [management event delivery](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-service-event-cloudtrail-management.html). The rules request read-only management events too. Estimate log duplication, queue volume and costs before installation.
3. Use one [CloudFormation template](../../permissions/templates/ostya-realtime/feed.json) or the equivalent [Terraform module](../../permissions/templates/ostya-realtime/main.tf.json) per enabled region. Supply Binding, ReaderPrincipal and ExternalId explicitly. Keep a separate stack or state per region and binding. Use the same binding for the regions of one connection. Never install both definitions into the same regional binding. Record ReaderArn and ReaderId from each installation. Use a separate monitor role for discovery. No feed grants a remediation permission.
4. Allow the monitor role ec2:DescribeRegions and cloudtrail:LookupEvents, iam:GetRole limited to the reader roles and events:DescribeRule and events:ListTargetsByRule limited to the bound rules. Restrict the monitor trust to the same worker principal and external ID. Each queue reader can inspect, receive, change visibility and acknowledge only its bound queue. Review access separately for resource checks. A replaced role must be reviewed and its immutable role ID repinned.
5. Supply a private, operator-controlled JSON array as a regular file with mode 0600. Every connection entry contains tenant and provider UUID strings, account as 12 digits, binding, principal, external_id, monitor, readers and policy. The monitor and each readers entry contain arn and id. Key readers by AWS region. Omit unapproved activity names. The following incomplete example is intentionally unusable.

```json
[
  {
    "tenant": "<tenant UUID>",
    "provider": "<connected provider UUID>",
    "account": "<customer account>",
    "binding": "<UUIDv4>",
    "principal": "<worker IAM role ARN>",
    "external_id": "<connection-specific value>",
    "monitor": {"arn": "<monitor ARN>", "id": "<monitor RoleId>"},
    "readers": {
      "eu-west-2": {"arn": "<ReaderArn>", "id": "<ReaderId>"}
    },
    "policy": {"owner": "Cloud platform", "activity": []}
  }
]
```

6. Back up the database and apply Django migrations 0126 and 0127 using the migration role. Check forced tenant row-level security and runtime grants for all four new tables. From the backend run `python manage.py process_realtime --bindings /run/secrets/ostya-feeds.json` once. Review any incomplete transport result. A successful poll only confirms transport checks. Use `--watch` on a dedicated worker for continued polling. Observe GET /api/v1/realtime/coverage as an authenticated user in the correct organisation. The route has no write operation.
7. On each approved pilot, record a harmless real event, CloudTrail location, delivery to exactly one bound queue, receipt and expected result for every required mapping. Do not force destructive operations. Record unexercised cases as missing. Confirm opt-in and telemetry loss revoke readiness. Exercise a fault only on a test rule, then recover and reconcile counts before restoring monitoring. A team owner must review all remaining blockers.

## Failure handling

- Each attempt is audited separately. The database enforces one receipt per tenant, connection, AWS account and CloudTrail event ID. The payload cannot choose the tenant. Acknowledgement follows commit. Replays can supply queue provenance to a lookup receipt in the same generation. The terminal check operation is idempotent. A quarantined event leaves a blocking gap and a limited diagnostic. Never attach raw CloudTrail messages or customer identifiers to issue reports.
- History repair shares a PostgreSQL advisory lock per account and region, with a 550 ms minimum interval and two pages per poll. It uses overlapping one-hour windows, a five-minute overlap and a two-minute ingestion delay. Durable compare-and-set checkpoints prevent stale writers from advancing a cursor. A stale token restarts the same window. Inspect lag if volume exceeds the polling budget.
- [CloudTrail LookupEvents](https://docs.aws.amazon.com/awscloudtrail/latest/APIReference/API_LookupEvents.html) cannot reconstruct data events or intermediate resource state. Keep an unresolved gap for unavailable history and require a scoped rescan and fresh evidence. Milestone 2 has no user-facing override for a gap. The next milestone owns running scoped checks, linking findings and notifying Alerts. Muting must preserve evidence and block automatic changes.
- Replay from a dead-letter queue requires explicit operator approval. For teardown, stop polling the selected binding, preserve the receipt register, drain or export both queues, and check that neighbouring feeds still work before removing only the approved stack or state. To roll back the UI and API, restore the previous images and keep the additive tables. Do not reverse the migration while evidence must be retained.

## Reproduce the checks

Run `python3 permissions/templates/ostya-realtime/build.py` from the repository root and verify the generated files are unchanged. Run cfn-lint on feed.json and use terraform init with the backend disabled followed by terraform validate in a scratch copy. Neither validation deploys infrastructure. The backend suite in api/tests/test_realtime.py uses PostgreSQL and the standard API test harness. Include the Alerts, alert review, Milestone 1 and RBAC regression tests. Run the UI unit and integration projects for Realtime, Alerts and sidebar navigation. Verify desktop, tablet and mobile on the authenticated preview. Never use a successful synthetic test as live acceptance.
