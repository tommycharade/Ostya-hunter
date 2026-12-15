# Realtime coverage on AWS

> **Live status** · Check the authenticated Realtime coverage panel. The [readiness model and verification record](realtime-readiness.md) includes earlier pilot results.

Open **Realtime** under Security in Ostya-hunter. The signed-in view shows each visible, connected AWS provider and its last successful inventory. Expand a region to inspect feed failures, history lag, unresolved intervals and each missing operation. An empty provider list means this user has no visible connected AWS accounts. It makes no claim about the rest of the organisation.

See the [initial inventory](realtime-coverage-verification.md), [live delivery and recovery report](realtime-coverage-live.md) and [revised operation register](realtime-coverage-followup.md) for historical pilot evidence. Leave account activation off while any required region or service is unproved.

## Decision rules

| State | Meaning |
| --- | --- |
| Pending | A provider awaits its first inventory, or an enabled region has just entered the inventory and awaits observation. |
| Degraded | Discovery failed or is stale, a feed cannot be verified, recovery is incomplete, or a required mapping lacks current evidence. |
| Ready | Every enabled region and registered global location has a healthy feed and all required classifications and outcomes are current. |

The account must pass as a whole. Inventory expires after 24 hours. Both the feed inspection and a matched queue probe must be less than 15 minutes old in every enabled region. Scan preferences never narrow the inventory. Reopen the view for a fresh assessment.

The authoritative [operation register](../../api/src/backend/api/realtime/catalog.py) defines the source, location, target paths, decision, candidate Prowler check, contract version, rationale, team and review date. The registry hash changes with mapping semantics. Check contract version 1 describes the outcome interface. It is independent of the Prowler package version.

| Global scope | Required event locations in the commercial partition |
| --- | --- |
| IAM, Organizations, CloudFront, Route 53 and CloudFront-scoped WAF | us-east-1 |
| Console sign-in, STS sessions and S3 account controls | Every enabled region, including us-east-1 |

These are conservative monitoring requirements for the defined register. The pilot does not establish coverage for every AWS service or API. Some [console sign-in events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-event-reference-aws-console-sign-in-events.html) appear outside the user's usual region. Review newly observed global activity before extending the register. An unclassified global change detected in history blocks the account. Other AWS partitions require a separate trust and location review.

Release tests must cover every required operation in every applicable region. A PASS or FAIL proves the check executed against its fixture. A FAIL indicates a finding. The three activity-only classifications still require explicit policy approval. Unsupported or expired mappings block readiness. Operators never need to trigger a destructive change to prove coverage. Keep every genuine receipt and outcome for investigation.

## Scoped evidence

Use the check version in the current register when calling `service.complete`. For EnableKey and DisableKey, pass the exact `DescribeKey` response's `KeyMetadata` as `observation`. For UpdateWebACL, pass the CloudFront `GetWebACL` response's `WebACL`. For PutRolePolicy, pass the decoded `GetRolePolicy` response with `Account` from the independently verified reader identity. Keep these observations in memory only. The trusted worker must perform each read against the original provider and resource before submission. The collector does not grant itself resource-read permissions or schedule these checks.

For activity classification, set `policy.activity` to a JSON array of explicitly approved operation names. A malformed list or any unrecognised name invalidates the list. After an inventory scope, policy or mapping change, verify fresh queue probes. A change to the operation register or Realtime implementation also requires renewed release qualification.

## Operator onboarding

1. Verify the provider belongs to the intended organisation and is connected. Use a fresh UUIDv4 per connection and an independently generated, unique 32–96 character external ID using letters, digits, underscore or hyphen. Keep the manifest outside the repository. The worker's AWS principal should assume only the approved role ARNs. Never put long-lived AWS keys in the application or UI.
2. Check customer trail coverage, global events and read/write management selectors across every enabled region. Confirm trail logging, ingestion and delivery in each location. Review [management event delivery](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-service-event-cloudtrail-management.html). The rules request read-only management events too. Estimate log duplication, queue volume and costs before installation.
3. Use one [CloudFormation template](../../permissions/templates/ostya-realtime/feed.json) or the equivalent [Terraform module](../../permissions/templates/ostya-realtime/main.tf.json) per enabled region. Supply Binding, ReaderPrincipal and ExternalId explicitly. Keep a separate stack or state per region and binding. Use the same binding for the regions of one connection. Never install both definitions into the same regional binding. Record ReaderArn and ReaderId from each installation. Use a separate monitor role for discovery. No feed grants a remediation permission.
4. Grant the monitor role `ec2:DescribeRegions`, `cloudtrail:DescribeTrails`, `cloudtrail:GetTrailStatus`, `cloudtrail:GetEventSelectors` and `cloudtrail:LookupEvents`. Limit `iam:GetRole` to the reader roles and `events:DescribeRule` and `events:ListTargetsByRule` to the bound rules. Restrict monitor trust to the worker principal and external ID. Each regional reader may inspect, receive, change visibility and acknowledge only its own queue. Review access separately for scoped checks. Review and repin the immutable role ID after role replacement.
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
7. Confirm a current release record in the API and workers. Verify the collector’s regional reader sessions arrive through their bound queues. Check all global rows and activity approvals. On an approved test feed, confirm that interrupted delivery blocks readiness and that a fresh probe and completed reconciliation restore it. Never generate an unsafe customer change to test an operation. Investigate any outstanding gap before activation.

## Failure handling

- Each attempt is audited separately. The database enforces one receipt per tenant, connection, AWS account and CloudTrail event ID. The payload cannot choose the tenant. Acknowledgement follows commit. Replays can supply queue provenance to a lookup receipt in the same generation. The terminal check operation is idempotent. A quarantined event leaves a blocking gap and a limited diagnostic. Never attach raw CloudTrail messages or customer identifiers to issue reports.
- History repair shares a PostgreSQL advisory lock per account and region, with a 550 ms minimum interval and up to ten pages per collector pass. It uses overlapping one-hour windows, a five-minute overlap and a two-minute ingestion delay. Durable compare-and-set checkpoints prevent stale writers from advancing a cursor. A stale token restarts the same window. Inspect lag if volume exceeds the polling budget.
- [CloudTrail LookupEvents](https://docs.aws.amazon.com/awscloudtrail/latest/APIReference/API_LookupEvents.html) cannot reconstruct data events or intermediate resource state. Keep an unresolved gap for unavailable history and require a scoped rescan and fresh evidence. Use the scoped recovery procedure below. A history lookup cannot renew a delivery probe.
- Replay from a dead-letter queue requires explicit operator approval. For teardown, stop polling the selected binding, preserve the receipt register, drain or export both queues, and check that neighbouring feeds still work before removing only the approved stack or state. To roll back the UI and API, restore the previous images and keep the additive tables. Do not reverse the migration while evidence must be retained.

## Recover a Regional Gap

Keep the collector running. Each verified reader session can drain up to ten batches of ten messages. A short batch can leave messages on the queue. Hunter acknowledges each message after storing the result. A global STS request sent through Northern Virginia with a literal `global` region requires the global STS hostname and an attributed serving region. Valid transit events never count as regional probes.

1. Inspect **Realtime** and resolve feed errors first. Wait for history recovery to finish and allow at least two minutes after the latest gap. Use the same release and qualification record on the API, workers and collector.
2. From the backend on a trusted operator host, use the tenant and binding identifiers from the private manifest. The worker must have access to the connected provider's encrypted role configuration and the authorized STS source. The command restricts the delegated session to read-only operations. Leave the feed reader roles unchanged.
3. Run the inspection without changing coverage.

```sh
python manage.py rescan_realtime --tenant "$TENANT" --binding "$BINDING" --region "$REGION"
```

Review each control's version, target count, failure count and outcome. An exhaustive inventory with no applicable targets is labeled `EMPTY`. Account-level controls require a result. Transition checks use paginated management history and bounded evidence for the feed's lifetime. Missing permissions, unavailable history, ambiguous deletions and partial results leave the gap open.

4. Run a fresh inspection with resolution enabled. Hunter checks the tenant, account, binding, provider credentials, inventory revision and exact interval again before recording the evidence digest and control summaries. A changed gap requires a new run.

```sh
python manage.py rescan_realtime --tenant "$TENANT" --binding "$BINDING" --region "$REGION" --resolve
```

5. Confirm fresh matched probes in every enabled region and check every global service row. A complete inspection can uncover failed security controls. Recovery preserves those outcomes and never remediates resources, sends alerts or manufactures delivery evidence. If the account is configured for observation only, keep `policy.mode` set to `observe` and verify that email remains disabled.

## Reproduce the checks

Run `python3 permissions/templates/ostya-realtime/build.py` from the repository root and verify the generated files are unchanged. Run cfn-lint on feed.json and use terraform init with the backend disabled followed by terraform validate in a scratch copy. Neither validation deploys infrastructure. The backend suite in api/tests/test_realtime.py uses PostgreSQL and the standard API test harness. Include the Alerts, alert review, Milestone 1 and RBAC regression tests. Run the UI unit and integration projects for Realtime, Alerts and sidebar navigation. Verify desktop, tablet and mobile on the authenticated preview. Never use a successful synthetic test as live acceptance.
