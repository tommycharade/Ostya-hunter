# Realtime detections in Alerts

**Ostya-hunter · 13 December 2026 · Monitor only**

Engineering on EC2 uses branch `codex/realtime-alerts-journey` and [PR #34 at bc04f029](https://github.com/tommycharade/Ostya-hunter/pull/34) as its base. The patch contains the Milestone 3 changes. The authenticated EC2 preview uses its own database. The shared preview and public application are unchanged. MT-012 independent live acceptance remains pending.

## What happens to a change

An entitled connection can collect a receipt, check the resource and record the result even without a matching subscription. Delivery also needs complete account coverage, a current monitor policy, an eligible failure and an authorised recipient. Realtime never applies a fix. Automatic remediation, dead-letter replay, new IAM grants and email configuration are outside this change.

| Story | Behaviour and verification |
| --- | --- |
| AR-301 | Read only the affected resources and required parent context. Test the seven bucket combinations, denied reads, transient retries, multiple instance targets and group interface context. The bucket control checks IgnorePublicAcls and RestrictPublicBuckets together at either level. It cannot by itself establish public exposure. |
| AR-302 | Scope each issue by organisation, account binding, location, canonical target and versioned control. Keep duplicate queue and lookup attempts separate from the receipt. Test incompatible versions, cross-organisation visibility and occurrence identity. |
| AR-303 | Store observation and arrival times separately. A newer comparable pass resolves the issue. Missing, denied, ambiguous or late evidence cannot do so. Recheck an uncertain target and create a new occurrence after a subsequent failure. |
| AR-304 | Existing rules retain scan behaviour. Realtime and Either can request immediate, daily or both. Exercise each combination, rule revision, downgrade, duplicate delivery and recipient scope. Digests count distinct issues and wait for pending work. Separate rules can each alert. |
| AR-305 | Keep evidence and routing decisions in PostgreSQL. Test disabled and observe-only policies, no matching rule, rollback during handoff, replay and loss of recipient access before send. A local mock captures the simulator call. |
| AR-306 | Require a reason and expiry for an issue mute. Preserve the audit record and suppressed observations. Test before and after enqueue, explicit unmute and expiry followed by both possible fresh outcomes. A mute cannot trigger an automatic change. |
| AR-307 | Start at an inbox notice. Follow the exact event and scan references, open the linked finding, then return through Realtime to the original inbox page. Display unavailable evidence explicitly. Assignment, acknowledgement and read status have separate effects. Reject actions against a previous occurrence. |
| AR-308 | Run both arrival orders on isolated PostgreSQL. Combine real API authentication and database transactions with synthetic AWS responses and a local mail sink. Validate the two-recipient sequence below. |

## Two-resource acceptance case

The owner subscribes to a broad Either rule and owns a second rule for A with a second named recipient. The owner receives separate notices for each rule. The second recipient receives only A.

| Step | Expected result |
| --- | --- |
| A via queue and history | Two transport attempts share one receipt. If A is first there are three notices across two rules. |
| Scan confirms A and finds B | Only B adds a notice. In reverse order the scan creates all four, then A adds none. |
| Open A, read it and repeat delivery | The second recipient sees the two source observations for A. The other recipient cannot open this private notice by ID. Repeated delivery invokes the sink once. Reading leaves the issue open. |
| Mute A, observe a failure, unmute, confirm recovery, then deliver an old failure | Keep the history without sending another notice or reopening the recovered occurrence. |
| Observe a new failure for A | A starts occurrence two. B stays on occurrence one. Three more in-app notices bring the total to seven. Revoking the second recipient before the next email suppresses that send. |

## Configuration and release conditions

1. Review migration `0128_monitor_journey` and upgrade API, worker, collector and UI together after taking a recovery point. The migration introduces three tenant-protected tables and a source field that defaults to Scan. Existing queue jobs and alert rules retain their original source.
2. Explicitly configure `policy.entitled` as true on an authorised operator connection and keep `policy.mode` set to `monitor`. This is a server-side entitlement. Read access must be appropriate for each scoped call. Collection can retain evidence while account readiness is degraded.
3. Refer to the [current register and pilot record](https://github.com/tommycharade/Ostya-hunter/blob/bc04f0297ba6733f7334b5e9fe10e7c00b2e6bda/docs/ostya/realtime-register-update.md). No previous proof carries over to the current 615 operation and region combinations. A feed gap requires bounded recovery or independent scoped evidence. A rescan cannot prove queue delivery.
4. Without prior state, deleted resources that require parent attribution cannot receive a definitive result. Missing context, incomplete pagination or a regional read that cannot prove a broader pass must remain incomplete. A scan-only issue without a bound receipt needs a comparable scan for revalidation.
5. Before live acceptance, prove current coverage and repeat the journey with an approved hosted test workspace, two authorised users and a delivery sink. Exercise actual tenant switching, cache invalidation, revoked roles and link expiry in the authenticated application. These remain separate from the synthetic checks and from MT-012. No live remediation is authorised.

## EC2 verification

The 39 API and UI files were tested over base `bc04f0297ba6733f7334b5e9fe10e7c00b2e6bda`. The SHA-256 of the binary Git diff for these source files is `983ef1e17f2b55266a773c74100b7c4719f63ad82197fb8d3c3bcd3c22b2f79d`. The two documentation files are outside this digest.

| Check | Result |
| --- | --- |
| Combined backend regression | 296 passed on a fresh PostgreSQL database with two dependency deprecation warnings. Includes 32 new journey cases plus Realtime, global checks, Alerts, RBAC and synthetic agent isolation. |
| PostgreSQL row security | The restricted role had neither superuser nor bypass privileges. The three new tables allowed same-tenant reads, hid foreign rows, rejected moving records to another tenant and prevented foreign updates. |
| UI unit regression | 252 passed across 33 test files for Alerts, Realtime and the sidebar. |
| Chromium integration | 21 passed across two suites. The 20 edited UI files matched both test containers byte for byte. |
| Standalone timeline | Inspected at 1440, 390 and 320 pixels. Verified visible keyboard focus, no horizontal overflow, a required mute reason, navigation in both directions, reload, history and a simulated loss of access. This used the actual components, local action stubs and synthetic evidence. |
| Read-only AWS replay | Separate replay passed. The worker combined 34 synthetic transport attempts into 17 receipts and 17 scoped results. A second drain produced no duplicates. Partial coverage blocked all notices. No live delivery credit. |
| Static and schema checks | Ruff, Prettier, ESLint, TypeScript and Django migration consistency checks passed. The API and UI were exercised in test containers. No production image was released. |

The first database isolation assertion ran with the privileged migration owner. The final suite explicitly verifies the restricted role before exercising the policies. The inbox navigation assertion also verifies the original page and notice anchor. All reported results use the corrected tests.

### Authenticated EC2 preview

The production-mode build runs on an internal Docker network with separate PostgreSQL and Valkey instances. The private tunnel accepts browser traffic on loopback. The database was freshly migrated through API migration 0128. The UI image starts with `b9e61f424740` and the API image starts with `d3e6c8f37431`. Their source trees are `069f05d0ad87` for the UI and `6b6e824383d3` for the backend API module. The production UI compiled and completed its type check and static generation.

- The monitor runtime must have row security and tenant-scoped privileges on issues, observations and mutes. The identity role must have no access to those tables. The startup test failed before these tables were added to the runtime checks. In the new preview database, revoking UPDATE on the issue table caused the startup check to refuse the grant set. Restoring that permission made startup pass.
- The Atlas and Birch workspaces contain independent synthetic users and mock AWS accounts. Their inbox examples were imported for navigation. The worker correctly recorded coverage pending for each scan and event. No delivery was credited and the mail route is disabled.
- Signed-out requests to Alerts, Realtime and the inbox required sign-in. Both accounts signed in and could open their own notice, observation history and source finding. Requests for the other organisation’s notice and finding, and attempts to acknowledge its issue, returned HTTP 404 in both directions. Chromium also verified denial of direct inbox and Realtime URLs across accounts.
- From the inbox, follow **View exact matches**, use the keyboard to open **View in Realtime**, refresh, select **View original alert**, then open the exact finding and return. The timeline fit at 1440, 768, 390 and 320 pixels. The rule editor defaulted to Scan and offered Realtime and Either. Selecting Either with immediate and daily notifications worked.
- A disposable notice verified assignment, acknowledgement, mute with a required reason and unmute at phone width. After reload the issue was still open pending a fresh check. The disposable records were removed. Both example workspaces were checked again after cleanup.

The private preview verifies the application with synthetic data. It does not establish live delivery, independent customer acceptance or permission to remediate.

### Reproduction

Use the existing Ostya-hunter test environment with an isolated PostgreSQL database and no external email delivery. Run from `api/src/backend` for the backend commands and `ui` for the frontend commands. Do not point the tests at a customer database.

```sh
python manage.py makemigrations api --check --dry-run --noinput
python -m pytest --create-db -q api/tests/test_realtime_alerts.py api/tests/test_realtime.py api/tests/test_realtime_global.py api/tests/test_alerts.py api/tests/test_alert_review.py api/tests/test_alert_milestone.py api/tests/test_rbac.py api/tests/test_agent_isolation.py
pnpm exec tsc --noEmit
pnpm exec vitest run --project unit --maxWorkers=1 'app/(prowler)/realtime' 'components/layout/app-sidebar/navigation-config.test.ts' 'app/(prowler)/alerts' --testTimeout=40000
pnpm exec vitest run --project integration --maxWorkers=1 'app/(prowler)/realtime' 'app/(prowler)/alerts' --testTimeout=40000
```

The additional regional replay and standalone viewport checks used private EC2 test fixtures outside the repository. No live customer identifiers, credentials or billing records are in the patch. The backend image ID was `2e11e83a14af`. The UI test and Chromium image IDs were `bd73cfb75d8c` and `91b7e8872443`.
