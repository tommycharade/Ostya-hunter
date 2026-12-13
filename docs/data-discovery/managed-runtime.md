# Managed Data Discovery runtime

**Engineering review only.** This path is off by default. It supports a single managed source per controller and on-demand work. It has no provisioner. Do not activate the public environment, provision infrastructure or grant persistent access from this guide. S01–S10 and MT-012 remain open.

## What a customer does

1. Follow [inventory and approval](onboarding.md) to select an AWS resource and review the proposed permissions. Hunter records the approval without reading content.
2. An approved source displays **Awaiting AWS setup** until the platform has a verified revision. The customer console handoff and return remain to be implemented. During testing the platform inputs and customer role are simulated. No customer supplies configuration files or controller keys.
3. **Validation required** means a controller has confirmed the runtime. In **Sources**, select **Validate access**. Review the account, source, region and processing account. Authorise the specific check and submit it. Revalidation uses the same confirmation. A change of runtime invalidates the previous choice.
4. Follow validation in **Scan history**. A successful check requires a signed manifest and independent confirmation that the expected task finished successfully. A queued request, empty scope or failed check never enables a new source.
5. Choose **New scan** for a validated source. Select limits, policy and full or sampled inspection. Managed schedules remain disabled. Access checks and scans are separate jobs. A scan has its own idempotency key, policy and coverage history.
6. Use **Disconnect** to close admission and request termination. Await explicit revocation confirmation. A terminated task alone cannot prove that AWS permissions and issued sessions have been removed.

| State or reason | Interpretation and next step |
| --- | --- |
| Controller offline | The managed switch, approved release or recent controller evidence is unavailable. Restore verification and refresh. |
| Runtime expired | Platform approval has elapsed. A new signed revision and a fresh access check are needed. |
| TRUST_FAILED | A role accepted an attempt without the required external ID or with a different ID. The worker made no content call. Review the customer trust policy. |
| WRONG_ACCOUNT | The account or exact assumed-role session failed identity checks. Verify the agreed reader and platform task roles. |
| EMPTY | The bounded request returned no items and no continuation. For logs this applies to the last hour only. |
| INCONCLUSIVE | A partial page or unexpected read prevented proof. No automatic continuation or scope expansion occurs. |
| ZERO_LENGTH | The object has no byte to read. For an encrypted object the decrypt result remains unknown. |
| DENIED or KMS_DENIED | Review permission for this selection and key. Keep the source disabled until a new check succeeds. |
| ACCESS_OK | All required checks passed for this selection. This establishes access to the sample only. Inspect coverage gaps on subsequent scans. |

## What is bounded

Only an authorised configure role can request validation. A managed request supplies a new UUID key, the displayed runtime UUID and an explicit true confirmation. The API binds consent to the revision under the organisation and source locks. It rejects a supplied policy for a probe. Stored history contains the actor, runtime identifier, time, stage results and reason.

The task first checks the two negative trust cases, then assumes the approved reader with the agreed external ID and checks the exact account, role and session. A service failure during either negative case cannot count as a denial. Each step honours the job deadline and cancellation checks. The probe disables SDK retries. For a nonempty S3 prefix the maximum is one list request with a one-item limit, one HEAD and one one-byte range GET with expected owner and ETag. A pinned version omits listing and specifies the version. CloudWatch uses one FilterLogEvents call with limit 1 over the previous hour and never requests unmasking. An event can be much larger than a byte. AWS masking depends on the log group's data protection policy. The worker discards the content and never submits units for a probe.

See the AWS references for [third-party trust](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_common-scenarios_third-party.html) and [partial log pages](https://docs.aws.amazon.com/AmazonCloudWatchLogs/latest/APIReference/API_FilterLogEvents.html).

## Platform release contract

Migration `0122_discovery_runtime_release` adds nullable encrypted release evidence on the immutable runtime record and a controller timestamp on the protected source. Existing rows receive neither. Keep the legacy pilot on its original stack and bindings. Managed execution does not consult the file-backed registry. Both the API and the operator process need the same platform processing account, application encryption key, release verification key and feature setting. The signing private key stays outside Hunter.

The following operations describe an integration protocol for a trusted platform service. They are not steps for customers. The operator command accepts a single tenant UUID and binding UUID. It never enumerates other organisations.

| Operation | Required evidence and effect |
| --- | --- |
| `discovery plan-runtime --tenant T --binding B` | Accept a JSON object on standard input containing `parameters` and an aware ISO `expires` within 30 days. Resolve the sealed grant, inventory, role and region. Return a plan without calling AWS. Retain this exact document privately. Regenerating it creates a fresh encrypted route for the same next revision. |
| Independent release review | Check the image signature and provenance against the actual Linux amd64 ECR digest. Review the original template hash, exact origin, egress controls, role pairing, disabled timer and cost envelope. The reviewer signs the exact plan with Ed25519 over the UTF-8 bytes of `ostya-discovery-runtime-v1:` followed by the compact sorted JSON from `onboarding.encode`. Hunter verifies the signed digest approval. It cannot independently establish build provenance from an ECR tag. |
| Separate provisioning gate | No command here creates a stack, downloads a customer credential, attaches a policy or publishes an image. Obtain explicit approval before any such action. A future provisioner must use the reviewed stack name and exact parameters, wait for success, then confirm the specific customer role and trust. No activation follows from a partial deployment. |
| `discovery verify-runtime --tenant T --binding B --apply` | Accept an envelope with `plan` and hex `signature` on standard input. Requires `DISCOVERY_MANAGED_EXECUTION` and the hex raw Ed25519 `DISCOVERY_RELEASE_PUBLIC_KEY`. Compare the original template, complete stack, outputs and active Standard workflow with the release. Resolve the controller secret by ARN and version. Append a sealed revision atomically and clear activation, schedule and heartbeat. Print only the revision ID. Exact replays preserve state. |
| `discovery reconcile --tenant T --binding B --watch` | Recheck the signed release, stack identity, workflow, controller secret and current grant every 15 seconds. A successful check records freshness for 60 seconds. Omit `--watch` for one cycle. Only a supervised process should run the loop. Monitor stderr, restart failures and outstanding attempts. |

The platform supplies `RepositoryName`, `ImageDigest`, `ApiOrigin`, comma-separated `Subnets`, `SecurityGroup`, `WorkerSecret`, `ScheduleSecret`, `ControllerSuffix`, `WorkerVersion`, `ScheduleVersion` and `ControllerVersion`. The controller suffix is the six-character ARN suffix. Each secret path is under `ostya/discovery/<binding>/`, with separate worker, schedule and controller names. The application derives the customer role, named worker, callback route, stack name and binding. Platform input must never contain key values or provider credentials.

Use different unpredictable keys for the worker, scheduler and locator. The controller bundle contains exactly `worker_key`, `schedule_key` and `locator_key`. The task execution role can load the worker value. The task role can assume only the agreed reader. The timer adapter receives only its schedule secret. Grant the callback service only a separately approved read of the pinned controller bundle. Keep the detached controller policy for the controller alone. Do not attach it to the web application, task role or customer provider. See [ECS secret versions](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html) and [Scheduler state](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-scheduler-schedule.html).

The worker and timer transport the sealed route in the Discovery-Route header. Exclude that header, signatures, review documents and claim responses from analytics, access logs and tickets. The route selects a tenant context. It cannot replace message authentication. The template hash is for compact, sorted original JSON. Review changes to the infrastructure and its pinned hash together.

## Recovery, rotation and cost

- A stale controller blocks admission, callbacks and publication. A failed runtime check closes the source and requests cancellation using recorded attempt coordinates only. A lost response during launch reuses the same execution identity. A missing task, multiple results or incomplete stop evidence can leave work pending. Escalate a stuck attempt, retain the record and verify actual termination. Never mark success or start a replacement from an empty task list.
- For renewal, drain outstanding work. Generate a new signed plan for the current grant with new versions of all three secrets. Preserve the locator key if stable evidence linkage is required. Register the new revision, start the supervised check and obtain fresh probe consent. Reusing an old scan policy after rotation is prohibited.
- For rollback, stop new requests, disconnect, reconcile termination and use the [offboarding procedure](foundation.md). Disable the managed flag, retain the schema and history, and keep the recovery controller available. Independently verify removal of customer trust and outstanding sessions. After approval, detach the controller policy, retire the dedicated runtime, versions and unused network resources, and account for retained logs. Never delete shared network paths or a live role to resolve a pending job.
- Estimate per binding before any billable change. At one poll every 15 seconds, 30 days of continuous observation can generate about 172,800 controller cycles before latency and retries. Each healthy cycle reads a stack, template, workflow and pinned secret. Include three stored secrets, callback secret reads, transport, task logs and retained data. A ten-minute task at 2 vCPU and 8 GiB consumes about 0.333 vCPU-hours and 1.333 GiB-hours. Include image pull and task startup time, a possible pre-claim retry, Step Functions, ECR, S3 or log API usage, KMS, endpoint or NAT charges and monitoring. Use the [AWS Pricing Calculator](https://calculator.aws/) with London rates, explicit traffic assumptions and a spending limit. This is a quantity estimate, not approval or a cost cap.

## Verification and remaining release gates

Use only disposable databases, generated keys and synthetic AWS responses. Run the API tests in `api/tests/test_discovery_runtime.py`, onboarding and legacy Discovery suites, the restricted-role isolation harness, scanner tests, frozen benchmark, UI unit and Chromium suites, and template lint. Run the packaged contract from the repository root with `API_IMAGE` and `SCANNER_IMAGE` set to matching local test images using `bash scripts/data-discovery/contract.sh`. Local PostgreSQL 16 Alpine and Valkey 8 Alpine images are required. The API test container has only a private database network. The scanner has no network and a read-only root. The synthetic transport forwards the original signed request bytes and headers into the Django HTTP handler. It checks both access probes, real local classification of synthetic email, stored findings and redaction. It cannot prove DNS, HTTPS or Fargate connectivity.

Before production, complete the console return and provisioning workflow, release signer and independent build verification, effective IAM and egress audit, fleet dispatch and stalled-work alerts, timer activation and revocation automation. Rehearse cancellation, rotation and cleanup on isolated approved live fixtures. Prove service-specific network exclusions, task identity, secret scope, denied and encrypted reads, cost, latency, retention and failure recovery against the actual release. Keep live acceptance separate from these synthetic results.
