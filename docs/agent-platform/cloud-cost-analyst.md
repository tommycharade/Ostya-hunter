# Cloud Cost Analyst

From **Agents**, mention **@cloud-cost-analyst** or open the agent directly. Choose an authorised AWS billing account, two distinct closed months in the past year, and unblended or amortized cost. The report shows estimated status, signed period and service changes, and the versioned AWS source evidence. This version covers the selected account and its services. It does not allocate spend to workloads or individual resources, query CUR exports or recommend purchases.

## Billing and report scope

A server-managed CostConnection links the tenant's connected AWS provider to a fixed linked-account ID, billing role, external ID and optional billing view. Admission and visibility require the billing permission and provider visibility. Execution checks the author's access and the frozen connection again before billing calls and report publication. Connections disabled by an operator become unavailable. A role in another account requires a restricted billing view. Account selection, billing view and credentials stay outside model input.

The existing AgentJob, Celery worker and Beat handle admission, idempotency, attempt leases and cancellation. Cost Explorer uses two separate requests for each closed month. The requests share the filter, metric, currency checks and inclusive-start/exclusive-end bounds. The controller checks the grouped figures against the ungrouped total using decimal arithmetic. The source report records AWS request IDs, retrieval time, currency, each reconciliation and query count. A mismatched total, mixed currency, missing total or exhausted pagination produces an explicit failure. AWS calls can still finish after a cancellation. The cancelled job cannot publish a result.

The worker writes the report to private, versioned S3 storage with an attempt-specific object key. The database stores the evidence version and digest. Evidence downloads require a fresh authorised request and expire after 60 seconds. Storage persists across stack deletion, so align bucket lifecycle with the deployment's report retention policy before a production rollout.

## AWS runtime

The runtime uses the HTTP invocation conventions from the [AWS sample pinned at a1065378bcf200449dfff06358347bf681c3b587](https://github.com/aws-samples/sample-cost-analyzer-agent/tree/a1065378bcf200449dfff06358347bf681c3b587), distributed under [MIT-0](https://github.com/aws-samples/sample-cost-analyzer-agent/blob/a1065378bcf200449dfff06358347bf681c3b587/LICENSE). Ostya owns billing execution, IAM, report validation and the UI. The runtime receives only ranked anonymous slots, direction and estimate flags. GPT-6 Luna selects which verified drivers to highlight. The UI renders the selected rows from Cost Explorer. The deterministic ranking is used if runtime highlighting is unavailable.

For a hosted pilot, deploy the billing-role template with the exact controller principal and a connection-specific external ID. In London, deploy the runtime template with a private ECR repository and a digest-pinned Linux ARM64 runtime image. Supply the explicitly approved US Bedrock project ARN and retention mode. The handler verifies the project and model before every inference. The controller is the sole runtime caller.

Apply the Prowler database migrations with `manage.py migrate --database admin`. Configure the API and worker with the stack outputs, then restart the worker and Beat.

| Setting | Value |
| --- | --- |
| `OSTYA_CLOUD_COST_ANALYST_ENABLED` | `true` |
| `OSTYA_COST_ARTIFACT_BUCKET` | `ReportBucket` output |
| `OSTYA_COST_AGENT_RUNTIME_ARN` | `AgentRuntimeArn` output |
| `OSTYA_COST_AGENT_RUNTIME_ENDPOINT` | `AgentRuntimeEndpoint` output |

An administrator can create the CostConnection in the authenticated server management shell with the approved provider, AWS account, role, external ID and optional view. Verify it against a synthetic project first. Then verify the exact p1 account and dates against an independent read, exercise denied access and cancel a pending run. The branch can serve the deterministic report before the runtime is configured. Keep the additive database migrations in place during an application rollback to preserve saved account comparisons.

## Verification record

On 12 December 2026, an independent read of AWS Cost Explorer covered October and November 2026 in one authorised AWS account. For both unblended and amortized cost, the service groups matched the separate monthly account totals in USD. Replaying the unblended responses through the EC2 comparison code also reproduced both totals and their difference across 39 distinct services. The replay used replacement request identifiers because the AWS connector omitted the original response metadata. No billing amounts or account identifiers are included here.

The authenticated preview used an isolated database, synthetic billing responses and a storage test double. Checks covered saved reports, keyboard access to service credits, desktop and mobile layout, job cancellation and refusal of cross-tenant report and evidence requests. The migration rehearsal applied migrations 0112 through 0116 on the admin database and verified the Beat schedule.

Both infrastructure templates passed AWS template validation. The runtime image built for Linux ARM64. A hosted pilot still needs to verify the following in the same build.

1. Confirm the selected account, billing role and external ID. Verify that another tenant and an unauthorised billing role cannot read the report.
2. Run each metric through the app and independently match dates, account, currency, service totals and signed change. Check the returned request IDs and retrieval timestamp.
3. Verify the saved S3 version and digest against the downloaded report. Check link expiry and reopening after a new comparison.
4. Confirm that an approved model run records AgentCore highlights and usage. Exercise the fallback separately. A deterministic result alone cannot verify model inference.
5. Cancel a running comparison and confirm that late work cannot publish, then check that the runtime session expires.
