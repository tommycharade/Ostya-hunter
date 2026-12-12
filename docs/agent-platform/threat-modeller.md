# Threat Modeller

The Threat Modeller assesses one saved AWS architecture revision under the `aws-stride-v1` profile. Launch it from **Review threats** on that revision or use `@threat-modeller` in **Agents** and select a revision. The review is a separate record with the design and scan evidence attached. Observations and suggested controls require human review.

## Runtime and ownership

Ostya-hunter resolves the caller, provider, revision, and matching Prowler snapshot. Its PostgreSQL `AgentJob` row carries the dispatch state, idempotency key, input digest, deadline, and fenced attempt. Celery Beat reconciles the row with the worker's claim and candidate in S3.

The CloudFormation template in `infra/threat-modeller/template.json` provisions the London Lambda worker, encrypted SQS queue and dead-letter queue, versioned KMS-encrypted artifact bucket, scoped IAM roles, and CloudWatch alarms. The worker receives short-lived S3 grants bound to exact attempt objects. It sends only the redacted allowlisted projection to the approved GPT-6 Luna Mantle project in Northern Virginia. Findings are converted to typed signals. Names, resource identifiers, paths, free-text instructions, and raw scan payloads stay on the platform side.

The role and model policy check precede every inference request. The worker uses `store=false` with the project's approved `default` retention mode. The pinned STRIDE-GPT source commit and licence are recorded beside the worker. The worker does design review from stored evidence with a two-minute runtime limit, up to two model calls, and two concurrent invocations for the environment.

## Enable in a pilot

1. Apply the template in `eu-west-2`, with the approved project ID and the platform workload principal. The first change set can omit the package parameters to establish the bucket and queue.
2. Bundle `workers/threat-modeller/handler.ts` to a Node.js 24 CommonJS `index.js` using the UI's locked esbuild toolchain. Include both notices in the ZIP. Upload it under `packages/<hex-sha256>.zip` in the template's bucket. Supply its object key, version ID, and base64 SHA-256 as `CodeKey`, `CodeVersion`, and `CodeSha256` in the worker change set.
3. Apply the API migrations and run the existing Celery worker and Beat. Configure `OSTYA_AGENT_ARTIFACT_BUCKET`, `OSTYA_THREAT_QUEUE_URL`, and `OSTYA_AGENT_CONTROLLER_ROLE_ARN` from the stack outputs. Set `OSTYA_THREAT_MODELLER_ENABLED=true` and set `OSTYA_THREAT_MODELLER_TENANTS` to the authorised pilot tenant UUIDs before making the API and worker available.
4. Use the same-origin API and the normal Ostya sign-in. The browser calls `/api/v1/agents` and `/api/v1/agent-jobs` via authenticated server actions. The S3 report link is issued after a fresh tenant and provider authorisation check.

## Verify and operate

Run the threat projection and agent job tests with the Prowler API test runner. Run the design-revision, Agents, and Bedrock transport tests with the UI runner. Run `workers/threat-modeller/pilot_probe.py` using the API Python environment and the scoped pilot role from EC2. The probe uses a synthetic architecture and reports the exact S3 claim key to audit after replay. Confirm one claim object version using the deployment operator's S3 read access. The application controller needs only current-object reads and explicit-version artifact reads.

Start a review in the pilot UI and confirm it links to the original revision, Prowler snapshot, and supported findings. Compare an assessment against a previous result for the same design. Confirm that a second tenant cannot open the assessment or artifact, and run cancellation with an outstanding attempt. A cancellation fences publication immediately and the worker checks its control marker before another model call. A submitted inference can still complete. Reconciliation shows whether the worker acknowledged termination.

If the queue reaches the dead-letter threshold, inspect the underlying failure before starting a fresh review. Existing envelopes carry expiring grants and are unsuitable for automatic replay. Disable tenant admission or roll back to a reviewed worker package using the CloudFormation change set. Historical reviews carry their original input and Bedrock contract hashes. The deployment's S3 object-retention policy governs report downloads.

## p1 pilot verification

On 12 December 2026, the staged production build submitted a synthetic order-fulfilment review from its saved revision. The London Lambda's published version 2 processed the SQS job with GPT-6 Luna. The controller published the report after 26 seconds. It cited the seeded Prowler finding and reported partial coverage because authentication, reachability, and data classification were unverified.

The desktop and mobile browser checks opened the exact saved revision, scan evidence, and cited Prowler finding. The signed JSON download matched the archived report. The API checks covered revision comparison, request deduplication, cross-tenant read denial, and cancellation both before dispatch and after the live Lambda claim. A repeated SQS delivery produced one claim version and the dead-letter queue was empty.

Seven focused API tests and twenty focused UI tests passed. The TypeScript checks, scoped lint, production UI Docker build, database migrations, and CloudFormation service validation passed. Verification used only the synthetic pilot tenant and evidence.


For a recorded confirmation such as `GET /status is intentionally public.`, Threat Modeller sends the declared exposure on the matching request flow alias. The design retains the full confirmation. The hosted review receives the exposure value alongside the existing evidence gaps and uses it as user-stated design intent.
