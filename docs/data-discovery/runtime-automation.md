# Managed runtime creation and retirement

**Engineering review only.** The automation switch defaults off. No live stack creation, IAM change, customer read, public release or live acceptance is authorised by this guide.

## Responsibilities

The customer [selects and approves one resource](onboarding.md), then returns to **Sources** to follow [CloudFormation setup and validation](scheduling.md). They never need command-line access to Hunter, a backend configuration file or a platform key. **Disconnect** blocks new work, removes saved schedules and requests termination. It does not delete a customer's AWS stack. The customer's authorised AWS administrator controls that action.

A private platform runner invokes the Django management command **discovery_runtime**. It accepts a single tenant UUID, binding UUID and operation. There is no HTTP route for creating or deleting platform infrastructure. Every dry run reads current tenant state and returns the unsigned review document. It makes no AWS call or database change. Limit access to the operator channel. Plans identify resources and are unsuitable for general application logs.

| Responsibility | Required input and boundary |
| --- | --- |
| Release reviewer | Complete the [signed runtime plan](managed-runtime.md) using the independently reviewed image, infrastructure hash, network, existing secret ARNs and pinned versions. Keep the Ed25519 private key outside Hunter. |
| Change reviewer | Check the exact action, tenant, scope decision, region, processing account, customer account, physical stack ID when present, image and timing. Review IAM, cost, owner and rollback separately. Use a different approval key. |
| Platform operator | Provide a dedicated processing-account identity for creation or retirement. Restrict stack operations to the one reviewed stack, restrict underlying service permissions to the approved resources and keep grant authority out of web and worker processes. The command supplies no service role override. |
| Customer verifier | After platform retirement, use independently authorised, temporary read-only credentials in the correct customer account. Permit IAM GetRole only on the specified reader. The command never reuses the content role, accepts credentials in JSON or grants itself access. |
| Customer administrator | Verify the account, role and stack output against the original approval. Remove only that customer's dedicated reader stack under the customer's change process. Preserve unrelated stacks, buckets and keys. |

The runtime automation uses existing dedicated platform inputs. Creation of networking, registry, images, secret versions, IAM permissions for the runner and independent signing services remains a platform prerequisite. Version rotation uses the reviewed renewal path. Automatic in-place updates, forced stack deletion and deletion of retained telemetry or shared resources are excluded.

## Approval envelope

Set DISCOVERY_AUTOMATION_PUBLIC_KEY to the raw Ed25519 verification key encoded in hex. It must differ from DISCOVERY_RELEASE_PUBLIC_KEY. DISCOVERY_RUNTIME_AUTOMATION gates every apply operation. A new release also requires DISCOVERY_MANAGED_EXECUTION, a matching DISCOVERY_PROCESSING_ACCOUNT and the scheduling switch if the signed timer is enabled. Retirement remains possible after managed execution is switched off. No switch or key is enabled by this change.

All operations take --tenant and --binding. The table uses management command arguments only. Send JSON on standard input through a private channel. Keep the input, encrypted routes, templates, account identifiers and full AWS responses out of shell history, CI output and support tickets.

| Operation | Preview input | Approved step |
| --- | --- | --- |
| provision --template PATH | A JSON object containing release, the existing signed runtime envelope. Supply the reviewed infra/data-discovery/runtime.json file. | Submit the same release plus approval. One step creates or reconciles a dedicated stack. Only a matching successful observation can register the initial revision. |
| deprovision | No body. Requires a revoking grant with no active work. | Submit approval for the displayed physical ID. Recheck the template and parameters. Delete the verified platform stack only. Wait for positive completion and worker absence. |
| check-reader | No body. Requires platform retirement. | Submit approval for this observation in the customer's read-only context. Repeat with a new review after the session waiting period. |

For an approved step the independent signer signs the bytes of **ostya-discovery-automation-v1:** followed immediately by the compact, sorted JSON review document encoded by onboarding.encode. The approval field contains plan and the hex signature. The plan must be identical to the reviewed operation. The 30-minute validity window is rechecked before work. No signer is implemented in Hunter. The release and change approvals serve separate purposes.

Use --apply only after independent authorisation. Optional --watch polls one approved stack operation every 15 seconds for up to 20 minutes. A timeout returns the last pending state. Recheck before continuing and renew approval if necessary. The customer check always runs as a single observation. A successful command exit can represent pending work. Consume the returned state and require the terminal state for each phase.

## Provisioning and recovery

1. On a new approval, the operator verifies the signed initial revision, exact template hash and current tenant authority. The application checks the caller account using [GetCallerIdentity](https://docs.aws.amazon.com/STS/latest/APIReference/API_GetCallerIdentity.html). A mismatched account blocks the action.
2. Before [CreateStack](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateStack.html), Hunter commits a tenant-scoped intent and derives a stable request token from its identifier. The reviewed template needs named IAM acknowledgement. A failed creation requests rollback. A retry never silently changes the signed revision or creates a second stack.
3. A lost reply triggers read-only recovery. The deterministic name is only a lookup key. Hunter requires the matching root [stack event](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_StackEvent.html), request token and account-bound stack ID. Recovery checks at most four pages. If the call never reached AWS, the event is missing or the result is ambiguous, keep the source disabled and escalate for independent inspection. Never clear a pending record just to retry.
4. An explicit first-attempt AWS access refusal records a rejection. It never triggers a second create or a stack deletion. Worker and reader absence checks still apply. CREATING and IDENTIFIED remain pending. FAILED requires investigation of rollback and cleanup. VERIFIED records the independent release verifier's result for the exact stack. The operator must still supervise reconciliation. The customer must still complete console setup and separately consent to the bounded worker check before scanning.

## Retirement and evidence

1. Disconnect the source or invoke the [retirement and drain steps](foundation.md). A missing task or uncertain stop blocks stack deletion. Do not close a pending attempt manually. Preserve historical evidence and any retention hold.
2. Review the dedicated platform stack. If a lost creation response is recovered during retirement, REVIEW_STACK_ID requires a fresh approval for that exact physical ID. WAIT_STACK lets creation or rollback finish first. Only a completed creation, update or rollback can enter automatic deletion. A foreign, nested, protected, changed or service-role-backed stack requires investigation. There is no automatic force or retain override.
3. [DeleteStack](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DeleteStack.html) acknowledges a request. DELETING remains pending until [DescribeStacks by unique ID](https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_DescribeStacks.html) returns DELETE_COMPLETE. WORKER_PRESENT blocks completion. For a source with no recorded runtime or creation intent, no stack is deleted. The worker absence check still applies. The original telemetry retention policy and externally supplied secrets require separate review and cleanup.
4. PLATFORM_RETIRED allows the independent customer check. Sources shows the suggested customer stack name only to the original approver with current configuration permission, outside exports. If the administrator used a different name, match the exact ContentRole output before taking any action. The London console link contains no identifiers or tickets.
5. Only a [GetRole](https://docs.aws.amazon.com/IAM/latest/APIReference/API_GetRole.html) NoSuchEntity response counts as absence. Denial, timeouts and an incorrect account never clear a grant. READER_PRESENT restarts the waiting period. The first absence produces SESSION_WAIT and an earliest check time. Wait 12 hours and five minutes, then perform a separately approved check. This conservative interval covers the [maximum standard AssumeRole session](https://docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRole.html) and a small clock margin. It is a product decision. Two samples cannot prove continuous absence or detect unrelated access paths. For suspected exposure follow the customer incident process and [review session revocation](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use_revoke-sessions.html).
6. REVOKED records the second check, updates the grant and clears the pending flag in one tenant transaction. History remains available. Reconnecting needs a fresh scope decision. The legacy confirm-revoked command is unavailable for managed grants.

## Validation boundary

Use the [test matrix](test-matrix.md) with disposable databases, local images, generated signing keys and simulated control-plane responses. Observe role replacement, permission denial, tenant isolation, rollback, interrupted creation, stop-only recovery, duplicate requests and clock boundaries. No staging or public environment accepts the synthetic evidence as live AWS verification. S01–S10 and MT-012 remain pending.
