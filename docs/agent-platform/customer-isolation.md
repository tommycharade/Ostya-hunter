# Ostya Hunter customer isolation

**12 December 2026 · EC2 development build · Live acceptance pending**

The scope covers Threat Modeller, Remediation Engineer and Cloud Cost Analyst. Incident Investigator remains parked. The previous Cloud Cost Analyst working tree, including the Agents route and billing onboarding, is a prerequisite for the change set. No production database, customer account or GitHub installation was used for these tests.

## Verification record

The final standalone run started from an empty database and removed the temporary database and private network on exit. The synthetic preview is independent of the public service.

The EC2 branch is `codex/customer-isolation`. The isolation changes depend on the billing onboarding and chat work in `codex/cloud-cost-analyst`. Review them against that branch. Both builds include the patch-only Remediation Engineer.

| Check | Observed result |
| --- | --- |
| Targeted API, worker, provider, permissions, sessions, architecture and deletion tests | 420 passed. Pytest reported 48 warnings, including dependency deprecations and timezone warnings in API key fixtures. |
| UI components, auth, server actions, chat and report proxy | 102 passed across 11 test files. Includes user changes, cross-tab invalidation and browser history restoration. |
| Synthetic acceptance with production database settings | Two independent signups, six simultaneous completions, matching request keys, both directions of access denial, budget enforcement, freeze, purge and owner deletion passed. The other organisation retained its own download access. |
| Interface review | Inspected the real access editor with synthetic settings at 1140 × 790 and 375 × 820. Checked keyboard operation and visible focus. This was an isolated component preview. An authenticated full-site browser journey remains part of staging. |
| Database configuration and templates | Both Compose configurations passed the credential checks. Django detected no missing API migration. Both AWS templates passed cfn-lint for eu-west-2. |
| Code checks | Full UI TypeScript check (tsc --noEmit), scoped Ruff, ESLint and Git whitespace checks passed. |

What the tests caught included a shared external ID in the old fixture, a form label that was difficult to select by its accessible name, missing cleanup permissions on two account tables and an empty user setting after a connection was reused. The tests retain ordinary access checks as well as refusal cases. The identity login can delete the associated rows and select the user reference on those two tables. It does not need the API key contents. Tenant evidence deletion runs under tenant row security.

## What a customer experiences

An independent signup creates an organisation. An invited member joins the organisation in the invitation. A person in more than one organisation has one active workspace. The Agents switches are personal preferences. An administrator with account-management access configures the organisation at **Roles → Agent access** (`/roles/agents`). Each agent starts disabled, including for an existing organisation without a policy. Choose roles allowed to read, run and download, enter a monthly run limit and save. Running and downloading both require read access. Run access also requires scan management for Threat Modeller and Remediation Engineer. Preparing a patch from a review additionally requires Threat Modeller read access and an approved repository binding. Cost results require billing access. Existing provider and repository visibility checks still apply.

Authorised colleagues can share results within an organisation. Chat is transient. A report read grant exposes the contents shown on screen. A download grant controls the export endpoint and cannot prevent someone copying text they can already read. Switches alone grant no access. Changing the organisation or user clears the old conversation and invalidates stale forms.

## Acceptance matrix

Each row identifies the main regression check. Test names without a file prefix are in `api/src/backend/api/tests/test_agent_isolation.py`. The repeated checks are intended to run on the same candidate build.

| Story | Implementation | Verification and failure criterion |
| --- | --- | --- |
| MT-001 · Database privileges | A one-shot migration process holds the schema credential. Identity and tenant connections use distinct restricted roles. Startup checks reject a privileged runtime or absent row security. | Run both isolated scripts below. Verify fresh signups and JWT access under production settings. `test_restricted_postgres_role_cannot_cross_customer` checks the database boundary. Fail if the identity login can access evidence or a runtime service receives the migrator password. |
| MT-002 · AWS onboarding | Bind a delegated scan to the registered AWS account and tenant external ID. Billing has a separate server-issued ID and explicit setup. Refuse trust that accepts a missing or incorrect ID. | `test_scan_trust_anchored_to_provider`, `test_aws_trust_must_reject_missing_external_id` and `test_billing_onboarding.py` cover the correct account, wrong account, weak trust, disconnected providers, denied requests, stale setup, revocation and service errors with synthetic STS. |
| MT-003 · Organisation policy | Store enabled state, role grants and limit per agent. Check membership, role and provider access again during processing. | `test_signup_defaults_closed_and_only_local_roles`, `test_revocation_blocks_queued_worker`, `test_removed_member_cannot_get_history` and the role editor/action tests cover unauthorised changes, injected fields, foreign roles, access loss and valid owner actions. |
| MT-004 · AWS execution | Short-lived credentials constrain report storage by organisation, job and attempt. A separate writer handles cost reports. Existing controller roles still bound task, queue and KMS access. | `test_session_scope_is_one_attempt` and `test_issued_aws_grant_is_short_lived_and_unique` assert the exact policy, changed scope between customers, 900-second lifetime and missing-role refusal across all three families. Lint stacks and verify effective IAM separately in staging. |
| MT-005 · Repository onboarding | Replace the shared pilot checkout with a revocable GitHub App binding per finding. Verify the selected repository, permission set, branch head, immutable template, digest, linked review and finding. Patch-only. | `test_source_uses_only_registered_installation`, `test_repository_enrolment_and_revocation_are_tenant_scoped` and the registered branch test in `test_remediation_agent_jobs.py` exercise two repositories, moved commits, overbroad tokens, missing grants and revocation. The GitHub transport is simulated. |
| MT-006 · Reports | Serve the stored result through authenticated application routes after checking the current grants, scope, version and digest. Private, non-cacheable responses. | `test_two_organisations_completed_results_and_downloads` for all three agents plus the UI artifact route tests verify correct bytes, foreign denial, immediate loss of download access, changed digest rejection and no bearer-link redirect. |
| MT-007 · Session and chat | Key the workspace by tenant and user. Invalidate across tabs and on restoration from browser history. Check the submitting user's scope again on policy save. | `organisation-boundary.test.tsx`, `actions.test.ts`, auth, proxy, workspace routing and tenant-bound session tests cover late replies, changed users, invalid sessions and stale saves. Repeat the multi-tab journey on a staging deployment. |
| MT-008 · Audit | Append organisation, actor, job, event, timestamp and units. Account managers can query `GET /api/v1/agent-jobs/audit`. Evidence and source text stay out of event payloads. | `test_budget_counts_once_and_audit_safe` and isolated acceptance check local receipts, absence of the other organisation's IDs, budget refusals and runtime restrictions on editing the event log. |
| MT-009 · Budgets | Lock the organisation's policy during admission. Count a unique admitted job once, including if it fails later. Separate monthly agent limits and an aggregate organisation ceiling. | `test_budget_counts_once_and_audit_safe`, `test_organisation_ceiling_independent_of_role_limits` and the synthetic run check identical request keys, retries, monthly ceilings and HTTP 429. These limits measure jobs. AWS spend and token charges must be monitored separately. |
| MT-010 · Offboarding | Freeze new work and credentials, request cancellation, wait for termination and a quiet period, erase versioned objects, then remove SQL evidence. Guard organisation deletion until cleanup completes. | `test_freeze_cancels_only_customer_and_purge_waits` and `test_version_purge_refuses_unexpected_key_and_partial_delete` check blocked purge, foreign keys, object versions, markers and partial failures. The database script exercises owner removal with the other organisation still active. |
| MT-011 · Regression suite | Give both customers similar resource names, matching request keys, distinct markers, independent identities and separately scoped sources. | Assert both directions of list, detail, cancel, audit and artifact access. Check positive results and rejected access, including a user in multiple organisations. Require the backend, UI and database checks below to pass together. |
| MT-012 · Two-customer pilot | The approved scope is two synthetic organisations. Real customer acceptance remains open. | Use the private PostgreSQL harness. Exercise concurrent cost workers with simulated AWS and four synthetic threat and patch publications. The live gate below still requires distinct authorised cloud and GitHub sandboxes. |

## Reproduce the checks

Run these in an isolated test environment with the matching dependencies. Use a disposable test database for pytest. The standalone database script creates its own private Docker network and PostgreSQL 16 instance. It publishes no ports and removes both on exit. It requires the local API test image and the postgres:16-alpine image. The mounted application code is read-only. The harness uses temporary credentials, real Django sessions, JWTs and SQL, simulated Cost Explorer and model results, mocked object storage and graph cleanup, and a simulated passage of the one-hour wait. Queues and cloud services stay disconnected.

From the repository root, set API_IMAGE to the local candidate's API test image. Then run the following.

```bash
bash scripts/agent-isolation/compose-check.sh
bash scripts/agent-isolation/database.sh
cfn-lint --regions eu-west-2 --template infra/cost-analyst/access.yaml infra/agent-isolation/purge.yaml
```

In api/src/backend, use the project's configured test settings and virtual environment.

```bash
python manage.py makemigrations api --dry-run --check
pytest api/tests/test_agent_isolation.py \
  api/tests/test_{cost_agent_jobs,billing_onboarding,remediation_agent_jobs,threat_agent_jobs,tenant_bound_sessions,authentication}.py \
  architecture_evidence/tests/test_{cost_controller,cost_explorer,threat_projection}.py \
  api/tests/test_views.py::{TestUserViewSet,TestTenantViewSet,TestInvitationViewSet,TestJWTFields,TestProviderSecretViewSet} \
  api/tests/test_rbac.py::TestUserViewSet api/tests/test_architecture_snapshots.py tasks/tests/test_deletion.py
```

In ui, run the following. Also run the repository's scoped formatting, ESLint and Ruff checks.

```bash
pnpm exec vitest run --project unit --maxWorkers=1 'app/(prowler)/roles/agents' \
  auth.config.test.ts 'app/(prowler)/agents' 'app/api/agents/jobs' \
  actions/architecture/cloud-cost.test.ts proxy.session.test.ts
pnpm exec tsc --noEmit
```

## Before staging

1. **Preserve the current state.** Capture a database snapshot, versioned artifact inventory, previous images and runtime settings. Drain existing jobs before switching grants. Retire old pilot credentials and sessions. Keep legacy test credentials out of source, bundles, logs and CI. A production operator must handle rotation separately.
2. **Separate database logins.** A fresh `scripts/ostya/stack init` generates the identity login settings. For upgrades, provision a new `POSTGRES_IDENTITY_USER` and random `POSTGRES_IDENTITY_PASSWORD` of at least 32 characters in the private runtime configuration. Keep the existing limited application login distinct. Pass `POSTGRES_ADMIN_USER` and `POSTGRES_ADMIN_PASSWORD` only to the schema job and database service. The migration entrypoint applies schema changes through 0117 and installs grants with `manage.py agent_database --install`. Recheck all runtime aliases with `manage.py agent_database`. An existing login's password is never silently replaced. Wait for replication before enabling traffic.
3. **Provision constrained AWS roles.** Review the updated `infra/cost-analyst/access.yaml`. Wire the writer output to `OSTYA_COST_WRITER_ROLE_ARN`, the controller to `OSTYA_COST_CONTROLLER_ROLE_ARN` and the versioned bucket to `OSTYA_COST_ARTIFACT_BUCKET`. The existing threat and patch controller roles require their own narrowly scoped bucket, queue, task, role-passing and key permissions. Verify effective permissions against an unrelated key, bucket, queue, task and role. The shared application and controllers remain trusted components. Isolate them further where contracts require dedicated infrastructure.
4. **Activate deliberately.** The operator flags are `OSTYA_THREAT_MODELLER_ENABLED`, `OSTYA_REMEDIATION_ENABLED` and `OSTYA_CLOUD_COST_ANALYST_ENABLED`. The organisation still needs explicit grants. Set `OSTYA_MONTHLY_AGENT_RUN_LIMIT` from 0 to 10,000 for the common upper bound per organisation, default 10,000. Individual agent limits are set in each organisation. Zero prevents new runs. The period resets at the first day of the UTC calendar month.
5. **Connect test accounts.** Use each organisation's own scan role template and designated external ID. Reconnect old delegated scan roles with mismatched IDs. The account's billing setup requires provider management, billing access and a cost read grant. Verify a separate Cost Explorer connection. For consolidated billing, confirm the underlying billing view and payer permissions independently of the application filter. The existing static-credential path is outside delegated-role verification.
6. **Enrol sources.** Confirm the GitHub installation and repository owner independently. Mount the GitHub App key privately at `OSTYA_GITHUB_APP_KEY_FILE` and configure `OSTYA_GITHUB_APP_ID`. Only a trusted operator runs `manage.py agent_source --tenant <uuid> --approved-manifest <private-file>`. The manifest specifies tenant_id, provider_id, read_roles, installation_id, repository_id, review_id, design_id, source_ref and scope. Scope binds revision_id, snapshot_id, finding_id, finding_state, check_id, resource_arn, template_path, repository, base_commit, logical_id, access_intent and source_sha256. Supply references only. The broker fetches the approved JSON template, verifies it against the cited finding and stores the frozen source. Use `--revoke <binding-uuid>` in place of the manifest to retire that binding. No source write, commit or deployment is authorised.
7. **Check rollback before rollout.** If preflight, policy or isolation checks fail, stop new work and hold the deployment. Preserve audit receipts. Revert images and database grants together from the reviewed rollback plan or restore an isolated snapshot for diagnosis. Never put the schema login into a running API to restore service. Revoked credentials, removed repositories and purged evidence must stay revoked or erased across restores.

## Offboarding and remaining acceptance

Use `manage.py agent_offboard --tenant <uuid> --action status` to inspect readiness. Freeze and purge require an explicit matching `--confirm-tenant <uuid>`. Freeze clears the rules, retires local billing and source grants, cancels queued work and requests termination of remote jobs. Independently revoke upstream trust and installation access. Wait at least one hour and verify termination before purge. Failed or unconfirmed termination blocks cleanup.

Only the separate cleanup principal should be able to assume the eraser role in `infra/agent-isolation/purge.yaml`. Supply its ARN as `OSTYA_AGENT_PURGE_ROLE_ARN` and a private `OSTYA_AGENT_ARCHIVES` JSON map with nonempty bucket lists for `jobs`, `remediation` and `cost`, including previously used buckets. Verify the inventory before deleting anything. Each session targets a single family and organisation prefix. An object outside that prefix or any partial deletion stops the operation. Recheck after fixing errors. Agent purge leaves a tombstone and audit trail until the parent organisation is removed. Copies already downloaded, backups, exports, operational logs, queue retention and external provider records have separate retention and erasure processes.

**MT-012 live gate stays open.** Use the exact release candidate in staging with separate authorised AWS accounts, two GitHub App test repositories and synthetic data. Use separate owners, a shared member with different permissions and a restricted member. Exercise invitations, sign-in, switch, sign-out, multiple tabs and mobile. Run all three agents simultaneously. Use distinctive markers and identical request keys, check citations, compare report hashes, retry and cancel jobs, and revoke membership, trust and repository access mid-run. Verify denied reads and no further publication. Check actual IAM, model, task and queue evidence. Retire one organisation and verify version removal, remaining retention, backups and continued service for the other. Record the build digest, anonymised request IDs, expected and observed outcomes, and cleanup proof. No real customer go-live follows from synthetic results alone.
