# Cloud Cost Analyst

In **Agents**, type a billing question directly in chat or choose **Cloud Cost Analyst** from the @ menu. **Available agents** lists the four agents and their toggles. Turning an agent off removes it from the @ menu and prevents it from receiving new questions.

Ask “What is my current month spend?” to see estimated month-to-date spend. The server fixes the date range when it accepts the request. The range starts on the first day of this month and includes today in UTC. Recent charges may still be missing. The comparison covers the same days of the previous month, capped at its last day. Saved results retain their original dates.

For a closed-month comparison, send a question such as “@cloud-cost-analyst Why did our AWS bill change from October to November 2026? Which services drove the change, and by how much?” Use two closed months in the past year. “How much did we spend last month?” compares the most recent closed month with its predecessor. The default metric is unblended cost. Ask for amortized cost to switch metrics.

The chat recognises English billing questions with named months, year-month dates or relative periods. A single available account is selected automatically. With multiple connections, include the authorised account label in your message. The parser resolves supported intents locally. It sends only the connection ID, months, metric and idempotency key to the job API. Account authority stays with the server. Unsupported periods and ambiguous connections prompt clarification. The free-form question stays in the open chat.

The reply reports the signed change and the largest increases and decreases from the reconciled service lines. Exact decimals drive the calculations. Each displayed amount is rounded independently, so subtracting two displayed monthly totals can differ from the displayed change by a cent. These figures explain which services changed. Resource allocation, workload attribution, usage causes and purchase recommendations are outside the scope of this comparison.

Answers, requests for clarification and progress updates stay in chat. Saved comparison links show the original account comparison in chat without starting a new lookup in AWS.

Type “Show my cost history” or “@cloud-cost-analyst history” to list recent saved comparisons in chat. Select a result to read it inline. **View cost details** opens that job without starting another comparison. To choose the months and metric manually, send “@cloud-cost-analyst open comparison”. Expand a service for full precision, or open a saved comparison. Cancelling a pending request in chat leaves previous answers intact. An already running comparison produces a conflict message and cannot be substituted for an answer to another question.

## Billing and report scope

A server-managed CostConnection links the tenant's connected AWS provider to a fixed linked-account ID, billing role, external ID and optional billing view. Admission and visibility require the billing permission and provider visibility. Execution checks the author's access and the frozen connection again before billing calls and report publication. Connections disabled by an operator become unavailable. A role in another account requires a restricted billing view. Account selection, billing view and credentials stay outside model input.

The existing AgentJob, Celery worker and Beat handle admission, idempotency, attempt leases and cancellation. Cost Explorer uses two separate requests for each billing period. For month-to-date questions, it also groups the current period by record type and checks the sum against the account total. When AWS applies credits, the account reply separates spend before credits, credits and net cost. The requests share the filter, metric, currency checks and inclusive-start/exclusive-end bounds. The controller checks the grouped figures against the ungrouped total using decimal arithmetic. The source report records AWS request IDs, retrieval time, currency, each reconciliation and query count. A mismatched total, mixed currency, missing total or exhausted pagination produces an explicit failure. AWS calls can still finish after a cancellation. The cancelled job cannot publish a result.

The worker writes the report to private, versioned S3 storage with an attempt-specific object key. The database stores the evidence version and digest. Evidence downloads require a fresh authorised request and expire after 60 seconds. Storage persists across stack deletion, so align bucket lifecycle with the deployment's report retention policy before a production rollout.

## AWS runtime

The runtime uses the HTTP invocation conventions from the [AWS sample pinned at a1065378bcf200449dfff06358347bf681c3b587](https://github.com/aws-samples/sample-cost-analyzer-agent/tree/a1065378bcf200449dfff06358347bf681c3b587), distributed under [MIT-0](https://github.com/aws-samples/sample-cost-analyzer-agent/blob/a1065378bcf200449dfff06358347bf681c3b587/LICENSE). Ostya owns billing execution, IAM, report validation and the UI. The runtime receives only ranked anonymous slots, direction and estimate flags. GPT-6 Luna selects which verified drivers to highlight. The UI renders the selected rows from Cost Explorer. The deterministic ranking is used if runtime highlighting is unavailable.

### Platform configuration

Deploy `infra/cost-analyst/access.yaml` once in London for the API and worker. Set `ApplicationRoleArn` to their exact IAM workload role and supply a randomly generated 64-character lowercase hexadecimal `ApplicationExternalId`. Keep that value in the server secret store. This configuration assumes the workload role and controller are in the same AWS account. The controller can write reports and read specific versions under `cost/` in the private, encrypted, versioned report bucket. The bucket is retained on stack removal. The controller can assume only Ostya billing roles in the dedicated path. The scan role needs no new permissions.

Optional model highlighting uses a separate runtime. In London, deploy the runtime template with a private ECR repository and a digest-pinned Linux ARM64 runtime image. Supply the explicitly approved US Bedrock project ARN and retention mode. The handler verifies the project and model before every inference. The controller is the sole runtime caller.

Apply the Prowler database migrations with `manage.py migrate --database admin`. Configure the API and worker with the stack outputs, then restart the worker and Beat.

| Setting | Value |
| --- | --- |
| `OSTYA_CLOUD_COST_ANALYST_ENABLED` | `true` |
| `OSTYA_COST_ARTIFACT_BUCKET` | `ReportBucket` from the access stack |
| `OSTYA_COST_CONTROLLER_ROLE_ARN` | `ControllerRoleArn` from the access stack |
| `OSTYA_COST_CONTROLLER_EXTERNAL_ID` | Server-side `ApplicationExternalId` used for the access stack |
| `OSTYA_COST_AGENT_RUNTIME_ARN` | `AgentRuntimeArn` output |
| `OSTYA_COST_AGENT_RUNTIME_ENDPOINT` | `AgentRuntimeEndpoint` output |

### Isolated EC2 controller sessions

When the API and worker use bridge networking with instance metadata disabled, use the host refresh service in `infra/cost-analyst/`. Keep IMDSv2 and the existing hop limit. Install `refresh_controller.py` in `/usr/local/lib/ostya-hunter/` and the matching systemd service and timer in `/etc/systemd/system/`. The service user in these unit files has the same numeric UID as the API and worker. Verify that mapping for each deployment.

Store the controller ARN, application external ID, expected EC2 instance identity ARN and session file path as `OSTYA_COST_CONTROLLER_ROLE_ARN`, `OSTYA_COST_CONTROLLER_EXTERNAL_ID`, `OSTYA_EXPECTED_INSTANCE_IDENTITY` and `OSTYA_COST_CONTROLLER_SESSION_FILE` in a root-only `/etc/ostya-cost-controller.env`. Set the file path to `/run/ostya-cost-controller/current.json`. Start the service and enable its timer. The service checks the instance identity and atomically publishes a 30-minute controller session every five minutes.

Mount `/run/ostya-cost-controller` read-only into the API and worker. Pass the controller ARN and session file path into both containers. Omit the controller external ID from container configuration in this mode. An absent, expired or mismatched session fails closed. The scanner keeps its own credential source. Check the existing database, signing-key directory and worker settings against the live container mounts before a replacement. Confirm that the cost reconciliation task is registered with Beat.

### Customer onboarding

1. Sign up and connect an AWS provider. After the provider connection succeeds, select **Set up billing access** in the Cloud Cost Analyst section. This is optional and does not block scanning. For an existing account open **Providers**, choose **AWS billing access** from its actions menu, then **Check billing access**. Both billing and provider management permissions and visibility of the provider are required.
2. Enable Cost Explorer in AWS. Download the private template, switch to the matching AWS account, upload the file in CloudFormation and review the named IAM role. The role grants only `ce:GetCostAndUsage`. For a payer account this can include organization billing data. Ostya always filters queries to the connected linked-account ID. Cost Explorer API charges may apply.
3. Once the stack is complete, select **Verify access**. The server checks that a different external ID is rejected and that the correct role can read the last complete month. A zero total is valid. An unavailable, malformed or denied result leaves billing disabled. Retry after IAM propagation or billing data availability. No AWS keys are entered in the browser.
4. Open **Agents** and ask Cloud Cost Analyst for current spend or a comparison of two complete months. Detailed comparisons and private report downloads are available in the drawer.
5. To withdraw access, choose **Disable access**, confirm, then delete the customer stack in AWS to revoke the trust. Disabling hides reports, stops new requests and invalidates queued work. Previously issued report URLs expire after 60 seconds. Stored versions remain subject to the operator’s retention policy. To reconnect, download a fresh template and update the existing stack or recreate it.

The authenticated `POST /api/v1/agent-jobs/cost-onboarding` action accepts an operation and visible provider ID. Only `prepare` returns a template. The server computes the account, role and external ID, and checks the setup version for `verify` and `disable`. Accounts with pre-existing operator-managed billing views or custom roles remain under operator control. The original `billing-role.yaml` supports those manual deployments with a separately authorised workload role. Preserve the additive database migrations on application rollback.

## Verification record

On 12 December 2026, an independent read of AWS Cost Explorer covered October and November 2026 in one authorised AWS account. For both unblended and amortized cost, the service groups matched the separate monthly account totals in USD. Replaying the unblended responses through the EC2 comparison code also reproduced both totals and their difference across 39 distinct services. The replay used replacement request identifiers because the AWS connector omitted the original response metadata. No billing amounts or account identifiers are included here.

The authenticated preview used an isolated database, synthetic billing responses and a storage test double. Checks covered saved reports, keyboard access to service credits, desktop and mobile layout, job cancellation and refusal of cross-tenant report and evidence requests. The migration rehearsal applied migrations 0112 through 0116 on the admin database and verified the Beat schedule.

The initial infrastructure templates passed AWS template validation and the runtime image built for Linux ARM64. The original hosted verification checklist follows. The access pilot below records the items subsequently exercised.

1. Confirm the selected account, billing role and external ID. Verify that another tenant and an unauthorised billing role cannot read the report.
2. Run each metric through the app and independently match dates, account, currency, service totals and signed change. Check the returned request IDs and retrieval timestamp.
3. Verify the saved S3 version and digest against the downloaded report. Check link expiry and reopening after a new comparison.
4. Confirm that an approved model run records AgentCore highlights and usage. Exercise the fallback separately. A deterministic result alone cannot verify model inference.
5. Cancel a running comparison and confirm that late work cannot publish, then check that the runtime session expires.


### Initial chat check on EC2

On 12 December 2026, a private authenticated preview answered the same October–November question on desktop and mobile. Each job sent four fresh, account-filtered Cost Explorer reads through a temporary bridge to the authorised AWS connector. Its two exact totals, signed difference and all 39 service changes matched independent reads for both months. The keyboard and touch detail links opened their respective job IDs. The drawer exposed all 39 lines and the exact amounts. An open-month question requested clarification, and cancelling another request preserved the earlier answer.

The pilot used a separate test database and a private worker on EC2. The connector omitted AWS request metadata, so the pilot recorded explicitly labelled content fingerprints. Evidence stayed local to the temporary workspace and the S3 download control was hidden. The preview used deterministic summaries. It did not exercise the persistent billing role, S3 or hosted model. A permanent deployment requires the server configuration described above.


### AWS onboarding and persistent access pilot

On 12 December 2026 the authenticated EC2 preview used a new signup and imported only the previously connected provider’s account metadata. It did not repeat scanner enrollment. The signup owner had billing and provider permissions, and the initial billing status was off. The AWS launch-step test exercised the optional prompt. The browser test used the same component from the connected provider’s menu.

Both the controller stack and the template downloaded from the UI passed CloudFormation validation. The first verification failed before the AWS role existed. After stack creation, verification rejected the wrong external ID and read the prior month with the correct one. The controller and EC2 roles had no direct Cost Explorer grant. The customer role had just one inline permission and no attached managed policies. AWS reported private, versioned and encrypted storage.

The live chat question and the drawer compared October and November 2026. Independent Cost Explorer reads matched all 39 service rows and both monthly totals for unblended and amortized costs. Both reports had S3 versions. Reopening the first comparison selected its original evidence link. The browser download matched the recorded SHA-256, and the signed URL returned HTTP 403 after expiry. No account IDs, external IDs or amounts are recorded here.

The isolated worker dispatched the production reconciliation function directly. This pilot used deterministic highlights. It did not exercise hosted model inference, production Beat scheduling or a separate customer AWS account. Backend tests cover permission loss, tenant isolation, stale setup, rejection of modified input, cancellation, revocation and denied reads. The UI checks cover AWS signup, existing provider access, keyboard focus, desktop and phone layouts, retries, disable confirmation and recovery from the empty drawer.

### Public Agents verification

The canonical page is `/agents`. A permanent redirect from `/lighthouse/agents` keeps saved review, proposal, design, revision and cost-report references. The sign-in return path includes the original query.

On 12 December 2026 the public EC2 site was upgraded after applying the eight additive migrations to a restored copy of the live database. The first restart used an empty signing directory. The deployment now binds the original key directory explicitly with automatic directory creation disabled. Provider, design and user IDs and the complete saved design revision fingerprints were unchanged. The controller rotated successfully on the host. The public connection has an independent external ID and read-only role.

The owner-scoped public comparison was submitted through the server, picked up by Beat and completed by the worker. Four Cost Explorer queries reconciled 39 service lines across October and November. The version-specific report download matched the database digest. The public site required sign-in for the comparison and declined anonymous downloads. The same production UI image was exercised with an authenticated private workspace on desktop and mobile. No owner credentials were changed.
