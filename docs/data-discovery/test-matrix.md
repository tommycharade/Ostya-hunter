# Data Discovery Traceability Matrix

Use the [test strategy](testing-strategy.md) for owners, prerequisites, stop rules and sign-off. References are sections in the supplied Ostya Presidio AWS Scanner Design and Implementation Roadmap. P0 covers correctness and safety, P1 covers readiness. Both require evidence before admitting customers. "Local" describes the scope of available checks. "Pending" requires a later environment or reviewer. Record the outcome per candidate in the [verification log](verification.md).

## Reproduction

Run from the indicated directory with the repository prerequisites installed. Use a disposable test database only. Check out the same SHA for each component.

| Suite | Directory | Invocation |
| --- | --- | --- |
| API | api/src/backend | `python -m pytest -q api/tests/test_discovery.py api/tests/test_architecture_snapshots.py api/tests/test_threat_agent_jobs.py api/tests/test_views.py::TestTaskViewSet --create-db` |
| Database | api/src/backend | `python manage.py showmigrations api` and `python manage.py makemigrations --check --dry-run` with test settings |
| Worker | services/data-scanner | `uv sync --locked` then `uv run --locked python -m pytest -q` |
| Quality | services/data-scanner | `uv run --locked python benchmark.py` and `uv run --locked python challenge.py` |
| Browser | ui | `pnpm run test:integration data-discovery` and `pnpm run test:unit data-discovery app-sidebar resource-detail-content use-resource-drawer-bootstrap` |
| Full UI | ui | `pnpm run healthcheck && pnpm run lint:knip && pnpm run test:unit && pnpm run test:integration && pnpm run build` |
| Templates | Repository root | `cfn-lint -r eu-west-2 -t infra/data-discovery/*.json` |
| Packaged worker | services/data-scanner | Follow [offline verification](verification.md#offline-worker-verification) on the reviewed Linux image. |
| Managed release | api/src/backend | `python -m pytest -q api/tests/test_discovery_onboarding.py api/tests/test_discovery_runtime.py api/tests/test_discovery_scheduling.py api/tests/test_discovery_automation.py` with repository templates mounted at the repository root or under `/code` |
| Custom rules | api/src/backend | `python -m pytest -q api/tests/test_discovery_detectors.py api/tests/test_discovery_scheduling.py api/tests/test_supabase_discovery.py` |
| Tenant isolation | Repository root | Set `API_IMAGE` to the local test image and run `bash scripts/agent-isolation/database.sh` against its disposable database. |
| Worker and API contract | Repository root | Set `API_IMAGE` and `SCANNER_IMAGE` to the reviewed local images and run `bash scripts/data-discovery/contract.sh` as described in the [runtime guide](managed-runtime.md). |

## Local and Pull Request Cases

| ID | Priority | Spec | Owner and suite | Arrange and act | Acceptance |
| --- | --- | --- | --- | --- | --- |
| D01 | P0 | 4.2, 6.5 | Security, API | Register approved and mismatched bindings. Switch tenant and provider visibility. | Reject mismatches. Foreign sources, runs, units and issues are invisible. No state changes. |
| D02 | P0 | 6.5, 6.8 | Security, API | Submit signed work with wrong task, digest, key, time or permissions. | No unverified configuration release or accepted units. Recheck rights on every message. |
| D03 | P0 | 6.2–6.4 | Platform, API | Replay scheduled occurrences and launches. Cancel before retry and after a unit. | One run per key. Reconcile before terminal status. Keep partial evidence. Reject late writes. |
| D04 | P0 | 6.8, 7.1 | Platform, API | Deliver duplicate or changed units, conflicting manifests and success without a manifest. | Identical messages count once. Reject conflicts. Missing manifest fails finalization. |
| D05 | P0 | 5.2–5.3 | Detection, Worker | Inspect UTF-8, quoted CSV, JSON and JSON Lines. Inject duplicate keys, invalid bytes, truncation and parser limits. | Correct ordinal paths and offsets. Explicit gaps for failed or bounded extraction. |
| D06 | P0 | 8.2 | Platform, Worker | Substitute changed S3 objects, pinned versions, denied key access and read limits. | Stay in scope. Honor version and conditional reads. Report gaps and bounded work. |
| D07 | P0 | 8.2 | Platform, Worker | Replay masked events, repeated tokens, empty pages, duplicates and exact window boundaries. | Include start, exclude end. No duplicate units or infinite loop. |
| D08 | P0 | 4.3, 6.8 | Security, Worker | Cold start with network denied. Inject canaries and capture signed callbacks. | No outbound lookup, raw object key, log event or matched value. Verify signature and manifest. |
| D09 | P0 | 7.3, 9 | Product, API | Map a finding to a snapshot. Recheck the issue with denied, incomplete, failed and full negative runs. | Exact association only. Preserve prior observations. Only scoped full negative evidence can resolve. |
| D10 | P0 | 7.4 | Detection, Quality | Run frozen legacy regressions and independent synthetic set against the candidate. | Enforce fingerprint, counts, extraction, exact match, precision and recall as specified in the strategy. |
| D11 | P0 | 9.1 | Product, Browser | Open unvalidated and running sources. Submit a bounded scan. Change scheduling for logs. | Show access requirements and active state. Submit the correct source, units, request key, budget and window. |
| D12 | P0 | 9.1 | Product, Browser | Review unknown, partial, sampled and prohibited matches. Switch resource drawer assets. | Never present uninspected content as clear. Show only evidence for the chosen asset. |
| D13 | P1 | 11 | Operations, API | Compete for a tenant slot, replay a reservation, preview retention and apply to an eligible test binding. | Reject excess work. Respect holds and preserve unresolved or recent evidence. Alerts omit sensitive values. |
| D14 | P1 | 6.7, 12.1 | Platform, Templates and Database | Lint templates, apply migration on fresh test DB and run existing architecture and job suites. | Valid templates, no model drift, one migration chain and stable application behavior. |
| D15 | P0 | DD-09, DD-10 | Platform, signed runtime tests | Change a signed parameter, deployment status, stack account, worker ARN, secret version or workflow. Replay registration. | Reject drift and missing material without partial activation. Exact replays preserve state. An absent or stale controller blocks admission. |
| D16 | P0 | DD-09 | Security, scanner and browser | Replace the runtime after confirmation. Try a missing or wrong external ID, wrong session, empty group, continuation page and zero-length encrypted object. | Consent is specific to one revision. No trust failure permits a read. Never report successful validation on an inconclusive probe. |
| D17 | P0 | DD-09, DD-11 | Operations, API | Simulate drift during a job. Lose task evidence after a failed launch. Rotate all three versions. | Block claims and publication during drift. Require positive stop evidence before retry or terminal cancellation. Preserve findings and require a fresh access check after rotation. |
| D18 | P0 | DD-13 | Platform, packaged worker and API | Run signed probes and full scans on synthetic S3 and log fixtures through Django with network disabled for the scanner. | Both detect the seeded email. No cleartext value or object key in callbacks. The sealed route stays outside the URL. Both tasks must finish before results publish. |
| D19 | P0 | Console | Browser and API | Change workspace, account, role, ticket, expiry or runtime. Inspect the downloaded bytes, URL and audit. Replay a valid return. | Only the exact template downloads. No ticket in the URL or file. Only the original decision is accepted. A separate access check is mandatory. |
| D20 | P0 | Timer integrity | Controller and API | Attempt disabled scheduling. Change target, input, timezone or timer state. Deliver the pinned Lambda payload twice and substitute the worker key. | Reject drift or the wrong key. Admit at most one job and retain the UTC slot. |
| D21 | P0 | Schedule controls | Browser, API and worker | Change limits after consent, pause, resume, replace and rotate. Submit a one-off scan. Deliver stale, missed, overlapping, denied and over-budget occurrences. | No backfill. Show slot outcomes. Reconfirm changes. Manual scans preserve schedules. Rotation closes paused schedules and invalidates console tickets. |
| D22 | P0 | Platform approval | Operator command and API | Preview with valid signed release. Change tenant, signer, expiry, template, processing account or action. Disconnect during identity check. | No AWS calls on preview. A single valid approval cannot authorise a different operation or cross a tenant boundary. |
| D23 | P0 | Stack recovery | Operator command and contract | Lose the create response, substitute an event or stack, replay requests, simulate rollback and alter deployed parameters. | Require a matching root event and pinned physical ID. Never adopt by name. No forced or changed-stack deletion. |
| D24 | P0 | Access withdrawal | API, browser and packaged worker | Retire during work. Exercise denied reads, wrong account, role reappearance, expiry and both customer checks. Inspect read-only and export views. | No legacy bypass or access expansion. Deletion stays blocked until positive evidence. Keep scan history and hide stack details from ordinary readers and exports. |
| D25 | P0 | [Custom matching](custom-detectors.md) | Worker and API | Exercise all six methods with synthetic positives, near misses, context, exclusions and checksums. Reject unsafe syntax. | Preview returns counts. The two evaluator copies agree. Only expected entity IDs and offsets leave the worker. Built-in benchmark stays unchanged. |
| D26 | P0 | Publication and selection | Browser and API | Switch tenant or role. Edit a tested rule. Publish, amend, disable, restore and retry a stale selection or request. | Only authorised users see definitions. Edits invalidate consent. Replays preserve versions. New scans reject stale selections. |
| D27 | P0 | Worker assignment | Contract, API and scanner | Send manual S3, scheduled Logs and Supabase jobs. Replay a timer, disable the family, send an old claim or a foreign result, reuse a worker across jobs. | One job per slot. Pinned custom and built-in matches. No raw values, unselected entities or recogniser reuse across jobs. Disabled rules block new work. |
| D28 | P0 | Isolation and deletion | Restricted database harness | Give two organisations identically labelled detectors, test restricted reads and updates, delete one organisation and inject an identity privilege on the disposable database. | Rows remain tenant-scoped. Revisions reject updates. Only the deleted tenant loses its library. Startup checks reject unintended access. |
| D29 | P1 | Guided rule creation | API, unit and Chromium | Try all four templates, edit a draft, switch methods, collapse active options and replace unsaved edits. Submit an ambiguous request, a foreign response and a read-only request. | Drafting writes nothing, requires configuration rights and never grants approval. Manual entry remains available. Replacing edits requires confirmation. |
| D30 | P0 | Synthetic match preview | API, unit and Chromium | Test multiple matches, emoji, non-matches and literal markup. Simulate malformed, overlapping, missing and out-of-bounds spans. Review desktop and mobile wrapping and keyboard order. | The API returns counts and offsets without text. The browser highlights only valid positions in the supplied lines. A failed test or edit clears approval. |

## Pending Staging and Acceptance Cases

These cases are deliberately manual until an isolated environment and owners are available. For each case, save the specific evidence listed in addition to the common execution record.

| ID | Priority | Spec | Owner | Exercise | Acceptance and evidence |
| --- | --- | --- | --- | --- | --- |
| S01 | P0 | 4.1, 6.5 | Security | Onboard two tenants, exercise adjacent prefix, foreign log group, wrong external ID, denied decryption and revoked grants. | Only approved resources readable. Record masked access decisions and coverage reasons. |
| S02 | P0 | 6.8, 8.2 | Platform | Trigger manual and duplicate scheduled work for each source. Check regional routing, task identity and masked logs. | One execution per occurrence, correct digest and window. Reconcile counts with fixture manifest and recorded task IDs. |
| S03 | P0 | 6.3–6.4 | Platform | Interrupt before claim, before and after a unit commit and during finalization. Simulate API outage, throttling, cancellation and inventory removal. | Confirm bounded retry, stop and terminal states. No orphaned compute, double counting or silent resumption. Save sanitized timeline. |
| S04 | P0 | 4.3, 7.4 | Security | Inspect workflow history, callback traces, storage, error reports, exports and operational logs for source canaries. Revoke roles and repeat access. | Zero raw values or unrestricted evidence. Record searched surfaces and counts without the canaries. |
| S05 | P0 | 7.4 | Detection | Independently label representative supported examples per profile and format. Freeze before scoring. | Meet the agreed per-class thresholds. Record sample sizes, intervals, errors, exclusions and reviewer decisions. |
| S06 | P0 | 7.3, 9 | Product | Sign in, onboard, scan both sources, assign, except, expire, change exposure, remove content and verify. Check unauthorized export and tenant switch. | Correct asset, owner, design and provenance. Posture alone never resolves content. Save redacted journey and audit sequence. |
| S07 | P1 | 11.1–11.3 | Operations | Execute the approved concurrency and size matrix. Compare cold and warm runs and repetitions. | Meet documented load, cost and latency ceilings. Attach per-run usage and actual versus billable reconciliation. |
| S08 | P1 | 9.1 | Product | Rehearse keyboard, focus return, small screen, refresh, empty state, validation and service outage. | No clipping, inaccessible actions, duplicate submissions or ambiguous outcomes. Save redacted captures and acceptance decision. |
| S09 | P1 | 11.4 | Operations | Trigger alerts, hold and expire evidence, offboard a tenant and verify backup handling. | Named recipient acknowledges. Confirm retained and removed counts, no new reads or jobs and documented backup disposition. |
| S10 | P1 | 6.7, 12.1 | Platform | Upgrade a representative Hunter copy with existing jobs, drain, roll back, restore, re-enable one test source and retest. | Preserve old evidence, bindings and schedules. Record signed artifact identities and recovery times against approved targets. |

## Execution Record

Copy this row for each exercise into the restricted release record. Leave evidence links empty until an actual result exists.

| Case | UTC and owner | Candidate and environment | Inputs and limits | Expected and observed | Status and evidence | Defect, retest and sign-off |
| --- | --- | --- | --- | --- | --- | --- |
| S01 | Unassigned | Pending | Pending | See S01 | Blocked pending staging | Pending |
