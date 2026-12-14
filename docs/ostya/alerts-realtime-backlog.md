# Alerts and Realtime delivery backlog

**Ostya-hunter** · 5 milestones · 34 stories · EC2 branch `codex/alerts-hardening` based on [PR #32 at 43cc9b9b](https://github.com/tommycharade/Ostya-hunter/tree/43cc9b9b923954c945189821744a88527fb316c0)

Realtime observes activity and checks the affected resource. Alerts applies the customer’s subscriptions and delivers authorised notifications. One issue can have evidence from both services. Reading a message never resolves an issue.

## Milestone 1 delivery

AR-101 through AR-108 are implemented on EC2 and verified in the [authenticated preview](https://ostya-hunter-threat.tommooney.co.uk/alerts). See the [verification record](alerts-milestone-1-verification.md) for build identifiers, test outcomes, synthetic evidence and limits. The [operator guide](alerts.md) covers filter review, authorisation, coverage, recovery and archive behaviour.

The upgrade requires migrations 0121 through 0125. Pause sending, review pending jobs, take a recovery point and upgrade the API and worker together. Earlier queued or retrying jobs lack saved match references and will be suppressed. Their original inbox summaries are retained.

## Milestone 2 delivery

AR-201 through AR-206 are on [draft PR #34](https://github.com/tommycharade/Ostya-hunter/pull/34). The historical pilots covered 19 and 71 of the earlier 614 operation and region pairs. The [revised readiness model](realtime-readiness.md) requires release tests for all 615 current pairs, current delivery on all 17 regional feeds and coverage of every registered global service. Live acceptance is pending.

## Milestone 3 delivery

[EC2 implementation and verification](realtime-alerts-integration.md) covers AR-301 through AR-308 on `codex/realtime-alerts-journey`, based on PR #34. The code is monitor only. The integration tests use isolated PostgreSQL databases, synthetic recipients and a local sink. The authenticated EC2 preview passed the two-workspace walkthrough. Live customer acceptance and MT-012 remain pending. No partial rollout is authorised.

## Decisions that govern delivery

1. Require every enabled AWS region and global service from day one. An account with missing evidence cannot pass the readiness gate.
2. Shared operational rules belong to the organisation. Each needs a named team and an authorised backup owner.
3. Keep muted evidence and block automatic changes while muted. Require operator approval before dead-letter replay.

## Release gates

| Milestone | Accountable team | Stories | Exit evidence |
| --- | --- | --- | --- |
| 1 · Correct Alerts | Alerts engineering | AR-101 – AR-108 | Run the 15 review scenarios with corrected expectations. Prove the same rule in preview, worker, inbox and email across two synthetic organisations, an owner departure and a narrower follow-up scan. |
| 2 · Prove AWS coverage | Cloud platform | AR-201 – AR-206 | Require current regional delivery across the full account, including global routes, and release qualification of every applicable mapping. Show blockers per region and service. |
| 3 · Connect Realtime and Alerts | Realtime and Alerts engineering | AR-301 – AR-308 | Trace one resource from event through a targeted check, linked scan and recipient-specific notification to recovery and recurrence. Both source orders must agree. |
| 4 · Prove isolation and operations | Platform and security | AR-401 – AR-406 | Verify cross-organisation denials, resilience, replay controls and rollback on the release build. Independent live acceptance is a separate pending gate under MT-012. |
| 5 · Review writes separately | Security and account owner | AR-501 – AR-506 | Require action-specific approval, verified isolation, safe execution, independent validation and a tested reversal. Keep all customers in monitor-only mode until their own gates pass. |

Work in milestone order for release. Synthetic development may proceed ahead of live gates. The AR identifiers are backlog references. T01–T15 refer to the previous integration review. AL-1 and AL-2 identify the existing scan-alert implementation.

## How to verify every story

**Build and test** — Record commit, build digest, migration level, policy version, seeded fixture, expected outcome and actual result. Use deterministic clocks and isolated PostgreSQL with a restricted-role test. Keep original positive controls alongside negative cases.

**Test each boundary** — Exercise the API, worker and durable records as well as the UI where applicable. Check counts, evidence links, audit events, permissions and absence of unintended side effects. Repeat deliveries and vary event order.

**Accept on one build** — Run affected suites and replay dependent journeys after any shared change. Record redacted logs, screenshots and timing data. A missing prerequisite is a pending check. A mock proves local behaviour only.

**Keep releases separate** — Do not promote monitor-only Realtime on a partially covered account. Treat MT-012 and action approval as independent gates. Use the authenticated preview for verification and keep the public release separate.

## Milestone 1 · Correct Alerts

**Alerts engineering** — Run the 15 review scenarios with corrected expectations. Prove the same rule in preview, worker, inbox and email across two synthetic organisations, an owner departure and a narrower follow-up scan.

### AR-101 · Show the real recipient status

**Preview verified** · AL-2 · T08

As a rule manager, I want to know who can receive email before I enable a rule so that I can fix gaps in the on-call list.

**Acceptance criteria**

1. List active members of this organisation only. Confirm email only when the member’s current address is verified for that user. A pending member remains eligible for an authorised inbox entry.
2. Require Manage Alerts for the directory. Recheck membership, current address, verification and provider access before sending. Keep the lookup bounded as the directory grows.

**Testing strategy**

1. API and database tests cover an unverified user, a verified alias, case differences, address change, inactive and foreign members, and a forbidden role. Compare query counts for one and many members.
2. In the editor, select a pending user and a verified user. Verify both authorised inboxes and only one mocked email. Revoke access before dispatch and confirm no outbound call.

### AR-102 · Keep queued alerts across label edits

**Preview verified** · AL-2 · T07, T15

As an on-call engineer, I want to correct the name or description of a rule without losing notifications or changing when it started.

**Acceptance criteria**

1. Record the last edit separately from the effective policy time. Preserve the latter for a rename, description, resubmission or a change in the order of equivalent filter alternatives.
2. Changes to enabled state, trigger, filter meaning or recipient map invalidate prior jobs, even when reversed. Retain the original notice title. Apply the same cutoff to scans, digests and retries.

**Testing strategy**

1. Use a controlled clock across UTC midnight. Edit between scan completion and reconciliation. Expect one scan notice and one eligible digest. Repeat reconciliation and expect zero duplicates.
2. Parameterise change and restore for every policy field. Test an old rule without a policy timestamp, a reordered list and a full editor PATCH. Assert no replay of results from before activation.

### AR-103 · Check mutes again before sending

**Preview verified** · AR-102 · T13

As a recipient, I want email to reflect the original failures still eligible at dispatch while the inbox preserves the original evidence.

**Acceptance criteria**

1. Keep private references to the matching findings for each queued recipient. Recheck the original set against the tenant, visible providers, completed scans, rule filters, FAIL status and mute state at every claim.
2. If none remain or the legacy job has no references, suppress the send. For partial mutes, recalculate the count and highest severity. Never substitute a new match or expose identifiers in email.

**Testing strategy**

1. Mute after enqueue, after throttling and during delay. Remove a match and unmute a different match of equal severity. Assert no call, no extra attempt and an unchanged inbox snapshot.
2. Mix a critical and a medium failure. Mute the critical one and expect a single medium in the outgoing summary. Exercise a stale job and a different tenant. Confirm an ambiguous send is never replayed.

### AR-104 · Explain filters before saving

**Preview verified** · AL-1 · T01, T02

As an analyst starting from Findings, I want to know exactly which filters become recurring criteria so my alert cannot silently widen.

**Acceptance criteria**

1. Return the accepted filters, ignored inputs and reasons. Separate fixed unmuted FAIL semantics from one-time dates, scans and unsupported tags. Require explicit acknowledgement of any widening before save.
2. Reject an empty effective scope, inaccessible provider or unsupported channel on the server. Hide unsupported sources until available. Preserve valid criteria between preview and the saved rule.

**Testing strategy**

1. Round-trip mixed severity, check, tag, scan, date and status filters. Verify duplicates, grouping, empty inputs, unknown keys and a foreign provider cannot produce a broader rule silently.
2. In desktop and mobile browsers, open Findings, seed a rule, review omissions and cancel. Repeat and confirm. Compare displayed matches to the saved condition. Direct API bypass must fail.

### AR-105 · Tell missing coverage from zero matches

**Preview verified** · AR-104 · T03, T04

As a security lead, I need to know when a scan actually examined the scope of a rule so an empty result is trustworthy.

**Acceptance criteria**

1. Record provider, region, checks, resource scope, completion and observation time. Return Not evaluated, Partial coverage or Evaluated with counts, missing scope and freshness. Reserve No matches for complete evaluated scope.
2. Use the same coverage selector for preview, after-scan checks and digests. A targeted or narrower scan can add evidence only for what it examined. It cannot erase an unrelated full-scan failure.

**Testing strategy**

1. Seed no scan, failed scan, pass only, denied service, older full failure and newer unrelated partial scan. Match the exact expected status, counts and timestamp in every view.
2. Exercise two providers, a global control, identical completion times and a later covering pass. Change provider access mid-run. Only authorised results and gaps may appear.

### AR-106 · Show missed evaluations and recover safely

**Preview verified** · AR-102, AR-105 · T11, T15

As an operator, I want to distinguish a silent rule from missed processing so I can recover after a worker outage.

**Acceptance criteria**

1. Show effective start, last eligible evaluation, next digest, latest successful processing and missing intervals. Distinguish disabled, no match, no access and worker failure. Preview sends nothing.
2. Record missed work outside automatic catch-up. Restrict authorised backfill to a stated window and eligible policy revision. Deduplicate by organisation, rule and scan or UTC day. Never replay uncertain email.

**Testing strategy**

1. Freeze time at the 48-hour boundary, at 49 hours and across midnight. Exercise duplicate completion, a partial digest, an older scan and a newly created rule. Assert every excluded interval has a reason.
2. Stop a worker, restart it and race two reconcilers. Verify one logical evaluation, one notice per eligible recipient and one audited recovery. Deny a foreign operator and out-of-window backfill.

### AR-107 · Give shared rules durable ownership

**Preview verified** · AR-101, AR-102 · T14

As an organisation administrator, I need a named team and a backup owner for each shared rule so a staff departure cannot silently stop monitoring.

**Acceptance criteria**

1. Require a same-organisation team, an active authorised backup and an explicit scope ceiling. Evaluate within the organisation grant and each recipient’s current scope. Keep personal rules private unless deliberately converted.
2. Removing the creator must leave a valid shared rule running. Block removal of the last valid owner through normal edits. On external revocation, flag degraded ownership and pause unauthorised paths. Audit reassignment.

**Testing strategy**

1. Test conversion, creator departure, team deletion, backup removal, account disable and scope reduction. Compare authorised counts before and after transfer. A replacement must never inherit broader access.
2. Run two simultaneous transfers and a queued send. Expect one committed owner version and no stale disclosure. Test foreign team IDs and cross-organisation backup claims through API and UI.

### AR-108 · Retain history and link exact evidence

**Preview verified** · AR-103, AR-105, AR-107 · T05, T09, T10

As an incident reviewer, I need the precise evidence behind an alert after a rule is changed or retired so I can explain what happened.

**Acceptance criteria**

1. Archive operational rules without cascading away their revisions, evaluations or notices. Show the original scope, criterion, timing and match count. Keep read state independent of delivery and resolution.
2. Use an authenticated, paginated match view for scan, digest and inbox-only notices. Reauthorise every request. Identify expired or restricted evidence without exposing hidden resource names or counts.

**Testing strategy**

1. Create a scan with ten failures and a two-match rule. Verify exactly two links after rename, mute, disable and archive. Mark read twice and verify email state and issue state are unchanged.
2. Try altered links, revoked access, tenant switch and evidence expiry. Verify retired rules stop scheduling. Rehearse an upgrade with legacy notices and prove unavailable detail is labelled honestly.

## Milestone 2 · Prove AWS coverage

[Engineering completion and remaining live gate](realtime-register-update.md)

**Cloud platform** — Every enabled region and global service has current evidence for its required mappings. Show the account losing and regaining readiness when a region is enabled. No partial account goes live.

### AR-201 · Inventory every required location

**Inventory verified in p1** · AR-105 · Account onboarding

As a cloud administrator, I need the actual monitoring boundary for each connected AWS account before I can trust its status.

**Acceptance criteria**

1. Bind discovery to the authorised tenant, provider, partition and account. Inventory all enabled regions independently of scan preferences. Maintain an explicit global-service register with expected event locations.
2. Record the inventory revision, last success and missing permissions. New regions enter Pending immediately. Unknown inventory, stale proof or unclassified global services block account readiness.

**Testing strategy**

1. Use a synthetic account whose scan preferences name two regions but whose inventory contains more. Simulate opt-in, disable, pagination, a denied read and an unexpected account ID. Check every state transition.
2. For an authorised pilot, compare the inventory with an independent account export. Verify the UI shows each gap, global coverage and the last refresh without exposing a different customer.

### AR-202 · Provision a customer-bound regional feed

**Regional feeds tested · Installation order corrected** · AR-201 · CloudFormation and Terraform

As a platform engineer, I want repeatable regional event collection so customers can opt in without granting broad standing access.

**Acceptance criteria**

1. Generate equivalent EventBridge, SQS and dead-letter resources for each enabled region. Make role and policy names collision-safe. Require explicit Ostya trust configuration and a unique binding for each connection.
2. Constrain senders and readers to the expected resources. Validate role identity before processing. Separate event consumption from resource reads. Exclude remediation permissions and unrelated upstream principals.

**Testing strategy**

1. Compare the two rendered templates and their event sets. Test concurrent regional installs, repeat deployment, least-privilege policy assertions, stale trust, wrong queue, forged origin and teardown of one region.
2. In an approved sandbox, confirm a harmless event reaches only its bound queue. Verify redrive configuration and confirm other regions remain functional after a controlled fault. Save sanitised receipts.

### AR-203 · Classify events and global operations

**55 operations classified · Live proof pending** · AR-201, AR-202 · Mapping register

As a detection engineer, I want a versioned record of which operations are collected and which checks they support so coverage claims can be tested.

**Acceptance criteria**

1. Catalogue the 24 distinct event names in the reviewed templates and inventory missing paths, including recovery operations. Define event source, account, delivery region, target resolver, decision and check version.
2. Classify every required regional and global operation as checked, activity only, unsupported or explicitly exempted. Record rationale, owner and expiry. Missing evidence or an unapproved exception blocks readiness.

**Testing strategy**

1. Contract-test both templates against the register. Replay success, denial, partial response and recovery fixtures for storage, identity, networking, logging, keys, compute, databases and flow logs.
2. Include global events delivered outside the selected scan regions, one request with multiple targets and a login with no state check. A template match alone must never count as a verified finding.

### AR-204 · Validate and persist each receipt once

**Live deduplication verified · STS attribution tested synthetically** · AR-202, AR-203 · Ingestion

As an operator, I want duplicate and misrouted events handled safely so neither service processes another customer’s activity.

**Acceptance criteria**

1. Resolve tenant and provider from the trusted connection. Check source, account, region and event schema. Quarantine mismatches and malformed envelopes with limited diagnostics. Do not trust payload tenant fields.
2. Persist a unique receipt keyed by organisation, connection, account and event ID before acknowledging delivery. Keep transport attempts separately. A duplicate can resume unfinished work without repeating a completed effect.

**Testing strategy**

1. Replay concurrent copies through SQS and lookup, including reversed order, a reused ID in two tenants, malformed records and missing IDs. Verify exactly one accepted receipt in each valid scope.
2. Crash before persistence, after commit and before acknowledgement. Restart and inspect checkpoints, quarantine and audit records. No lost accepted event, mixed-tenant data or duplicate downstream job is allowed.

### AR-205 · Recover gaps with bounded lookup

**Paris history recovery verified · Scoped rescan verified synthetically** · AR-204 · Fallback

As an operator, I want interrupted regional feeds reconciled with available management history and explicit evidence of any remaining gap.

**Acceptance criteria**

1. Persist per-connection, region and time-window cursors. Page through overlapping windows within a shared request budget. Advance only after durable processing. Reuse the same validation and deduplication path.
2. Show lag, fallback usage and the unrecoverable interval. Never infer complete data-event coverage, a successful check or an intermediate state from incomplete history. Require a scoped rescan when needed.

**Testing strategy**

1. Fake throttling, pagination, a stale token, a restart and late events at both window edges. Compare the receipt set to a reference sequence. Assert bounded requests and progress for a second account.
2. Interrupt one regional feed, replay history and restore it. Compare deduplicated counts. Exercise unavailable history and a missing data event. Require an explicit unresolved gap until valid proof arrives.

### AR-206 · Gate readiness on end-to-end proof

**Readiness checks implemented · Current live evidence pending** · AR-201 through AR-205 · Release gate

As a customer owner, I want an account-level view that identifies every missing region, service and unproved operation before monitoring is declared ready.

**Acceptance criteria**

1. Require a current release record for every applicable operation and location, fresh inventory, verified regional feeds and correlated queue delivery in every enabled region. Check global routes and activity approvals. Retain genuine receipts and scoped results independently.
2. Use Pending, Degraded and Ready with reasons and a responsible team. A healthy queue alone cannot pass the gate. Expire stale evidence and reevaluate after policy, inventory or mapping changes.

**Testing strategy**

1. Build a coverage matrix with one missing global service, one disabled feed, a stale proof and an unsupported mapping. Verify each independently blocks Ready. Reject copied evidence from another account.
2. Exercise every mapping in an isolated release test. For each live region, match the collector’s harmless reader request to its bound queue. Simulate regional expansion, lost telemetry, stale qualification and recovery. Lookup alone must never restore readiness.

## Milestone 3 · Connect Realtime and Alerts

**Realtime and Alerts engineering** — Trace one resource from event through a targeted check, linked scan and recipient-specific notification to recovery and recurrence. Both source orders must agree.

### AR-301 · Run the right check for the resource

**Implemented on EC2** · AR-203, AR-204 · Detection

As a responder, I want a risky API call checked against the exact resource it affected so I can separate observed activity from a confirmed failure.

**Acceptance criteria**

1. Resolve every affected resource from a validated receipt. Load only authorised resource and required parent context. Persist check ID, implementation version, observation time and evidence completeness.
2. Distinguish failed request, activity only, pending state, denied read, unknown, pass and fail. Retry eventual consistency within a bounded window. A successful API call alone cannot establish a violation.

**Testing strategy**

1. Replay the seven bucket inputs, including split account and bucket settings. Compare check output with the documented control. Never infer public access or all-four-flag compliance from a narrower check.
2. Inject a denied request, a missing parent, several returned resources, delayed state and a deletion. Assert one result per resolved target, no full-account fan-out and no fabricated pass.

### AR-302 · Keep receipts, issues and notices distinct

**Implemented on EC2** · AR-204, AR-301 · T06, T12

As a responder, I need a scan and a live check of the same failure to share a history without hiding separate resources or tenants.

**Acceptance criteria**

1. Bind an issue to organisation, provider account, region or global scope, canonical resource and comparable control. Preserve each source observation, its version and its actual observation time.
2. Bind delivery to occurrence, rule revision, channel and recipient. Duplicate transport attempts or equivalent repeated failures must never create new occurrences. Keep incompatible controls distinct.

**Testing strategy**

1. Property-test permutations of scan first, event first, duplicate, delayed and concurrent observations. Assert one open issue for A, a separate one for B and a separate history for another organisation.
2. Vary region, connection, check version and resource alias. Verify only approved identity equivalences merge. Replay an identical receipt during a database retry and compare logical counts.

### AR-303 · Resolve, reopen and reconcile safely

**Implemented on EC2** · AR-105, AR-302 · Lifecycle

As an incident owner, I want resolution to require fresh, comparable evidence and a recurrence to be visible as new work.

**Acceptance criteria**

1. Resolve only on a later, authoritative pass for the same scope and control. A missing row, denied read, unrelated partial scan, read receipt or failed request cannot close an issue.
2. Use observation time and record arrival time separately. When ordering is uncertain, retain the open issue and request a fresh check. On a new failure after recovery, open a linked occurrence.

**Testing strategy**

1. Test the sequence A fails, A fails again, B fails, partial scan omits A, A passes, an older fail arrives, then A fails again. Expect two occurrences for A and one still open for B.
2. Race delayed scan completion with a targeted result. Inject clock ambiguity and incompatible evidence. Assert one recheck, no premature recovery message and preserved prior evidence.

### AR-304 · Subscribe by source and frequency

**Implemented on EC2** · AR-104, AR-107, AR-302 · Rule editor

As a rule manager, I want Scan, Realtime or Either as a source so I can request immediate alerts and a digest independently.

**Acceptance criteria**

1. Keep existing rules scan-only on upgrade. Validate source, frequency and enabled channels on the server. A live subscription requires an entitled account and clear coverage state. Changing a rule does not replay history.
2. Preview uses the same filters as evaluation. Immediate delivery applies to newly qualifying occurrences. A digest counts distinct eligible issues by recipient and period and labels all contributing sources.

**Testing strategy**

1. Exercise every source against scan-only, event-only, both and unsupported evidence. Cross with immediate, digest and both. Verify old clients, invalid combinations and downgrade behaviour.
2. Use two recipients with different provider grants and two overlapping rules. Assert exact per-recipient reasons and counts. Do not release cross-rule consolidation until the owner selects its semantics.

### AR-305 · Route policy outcomes into Alerts

**Implemented on EC2** · AR-206, AR-301, AR-304 · Handoff

As a customer administrator, I need the account monitoring policy and each alert subscription to have separate, predictable responsibilities.

**Acceptance criteria**

1. Realtime decides what to observe, check and record under the account policy. Alerts decides who can receive which eligible outcome through a rule. No matching rule still leaves authorised detection evidence.
2. Persist the decision and policy version with a durable handoff. Reuse the existing recipient outbox. Default to monitor only. Unsupported, failed and suppressed paths retain a reason without triggering a cloud change.

**Testing strategy**

1. Table-test account disabled, observe only, monitor, no subscription, disabled rule, recipient revoked and policy revision during processing. Assert expected evidence, notice count and zero cloud writes.
2. Stop the consumer between decision and handoff. Replay and reconcile. Verify one authorised notice, no duplicate email and a trace from the event to the delivery record.

### AR-306 · Carry mute decisions across both services

**Implemented on EC2** · AR-103, AR-303, AR-305 · Safety

As a team owner, I want a mute applied consistently to scan and live detections without erasing the underlying evidence.

**Acceptance criteria**

1. Store the authorised mute scope, reason, actor and expiry. Display subsequent observations as muted. Suppress routine sends and cancel pending automatic changes. An indeterminate mute state blocks writes.
2. On unmute or expiry, recheck current state before any fresh alert. Keep the old history. Never release a backlog of suppressed sends or restart an old write. Expose escalation timing separately.

**Testing strategy**

1. Test mute before detection, after enqueue, on retry and during policy processing. Mix muted and active resources in a digest. Assert only current eligible matches contribute.
2. Advance the clock through expiry for a still-failing and a recovered control. Simulate a mute lookup outage and cross-organisation unmute. Assert no automatic action and a complete audit trail.

### AR-307 · Navigate from an alert to its sources

**Authenticated preview verified** · AR-108, AR-302, AR-305 · Product UI

As an analyst, I want a single inbox item to take me to the exact event, check and scan evidence I am permitted to inspect.

**Acceptance criteria**

1. Use the existing Alerts editor and inbox. Enable the real Realtime route only with a working backend, entitlement and permission. Show stream health, detection status, evidence times and a return link.
2. Keep read, assignment, acknowledgement and resolution distinct. Preserve filters and scroll position on return. Show clear states for no evidence, denied access, expired details, processing and errors.

**Testing strategy**

1. Browser-test both navigation directions, direct URLs, refresh, tenant switch, permission loss and browser history. Assert no broader Findings results replace a missing source.
2. Inspect desktop and phone layouts, long identifiers, focus return, keyboard-only navigation and screen-reader labels. Capture screenshots and verify cached data clears on organisation switch.

### AR-308 · Prove the shared customer journey

**Synthetic journey verified · Live acceptance pending** · AR-303 through AR-307 · Combined acceptance

As a release owner, I need a repeatable two-resource demonstration that both services agree from first observation to recovery.

**Acceptance criteria**

1. Use A and B with one Either rule and one A-only subscriber. Duplicate the first event through both transports, then confirm A and discover B in a scan. Only the newly qualifying B may add work for the broader rule.
2. Repeat with the scan first. Read, mute, recover, deliver older evidence and fail A again. Verify the evidence chain, current state, recurrence and delivery reasons independently for each recipient.

**Testing strategy**

1. Run the state sequence on a clean PostgreSQL database with a controlled clock and mocked delivery. Assert exact receipts, issues, occurrences, notices and rejection reasons after every step.
2. Repeat on an authorised monitor-only environment with a test sink. Save redacted timelines and UI captures. A successful example cannot replace [account readiness](realtime-readiness.md) or independent tenant acceptance.

## Milestone 4 · Prove isolation and operations

**Platform and security** — Verify cross-organisation denials, resilience, replay controls and rollback on the release build. Independent live acceptance is a separate pending gate under MT-012.

### AR-401 · Exercise every tenant boundary

**Planned** · AR-107, AR-308 · Synthetic gate

As a security reviewer, I want proof that no customer can read, change or trigger another customer’s monitoring through any supported entry point.

**Acceptance criteria**

1. Derive tenant and provider from the authenticated context for API requests and a validated binding for workers. Enforce row-level security on every new tenant table. Partition caches, attachments and job state.
2. Cover list, detail, search, counts, links, background tasks, retries, export and administration. Reauthorise on access and dispatch. A rejected request must leave no state change or disclosure.

**Testing strategy**

1. Use two synthetic organisations with overlapping labels, resource IDs and event IDs plus a multi-membership user. Run positive controls and reverse every access attempt under the restricted runtime role.
2. Rotate membership and provider access while work is queued. Exercise stale sessions, forged job references and browser account switching. Check logs, caches and destinations for the other organisation’s sentinel.

### AR-402 · Control evidence location and lifetime

**Planned** · AR-201, AR-302, AR-401 · Privacy

As a customer data owner, I want predictable storage and deletion so operational evidence stays within approved boundaries.

**Acceptance criteria**

1. Record origin, classification, retention and allowed destinations. Keep raw payloads local by default. Block cross-region summaries until authorised. Limit email and telemetry to approved fields.
2. Apply expiry, legal retention exceptions where authorised and offboarding to events, match references, exports, queues and backups. Retain a minimal deletion audit without recreating discarded evidence.

**Testing strategy**

1. Insert recognisable synthetic markers into payloads. Inspect normal responses, errors, exports, logs, email and retry records. Test denied movement, tenant-specific expiry and a controlled retention exception.
2. Offboard one tenant and restore a test backup. Reapply deletion records before serving traffic. Confirm the other tenant remains intact and old links fail without identifying hidden data.

### AR-403 · Require operator approval for replay

**Planned** · AR-204, AR-205, AR-401 · Recovery

As an on-call operator, I need an auditable way to recover a failed queue without re-sending alerts or taking cloud actions accidentally.

**Acceptance criteria**

1. Quarantine exhausted items with a bounded reason. Show a tenant-scoped preview of the exact queue, range, counts and expected effects. Require explicit operator approval bound to that selection and expiry.
2. Reject altered, expired or reused approvals. Revalidate current bindings and policy on replay. Deduplicate effects, prohibit automatic remediation on replay and hold ambiguous email acceptance for investigation.

**Testing strategy**

1. Inject poison records, transient failures and a post-commit crash. Replay a mixed batch twice and race two operators. Compare before and after receipt, issue, notice and action counts.
2. Attempt wrong-tenant, stale and widened replay. Verify denials, retained evidence, zero automatic writes and an audit trail identifying the approving operator, exact selection and result.

### AR-404 · Bound delays and share capacity fairly

**Planned** · AR-205, AR-305, AR-403 · Reliability

As a platform operator, I need one busy customer or stalled region to leave processing capacity for everyone else.

**Acceptance criteria**

1. Apply per-tenant and per-account budgets, bounded retries and fair scheduling. Report oldest pending work, ingestion lag, check time, handoff time and notification delay separately by region and source.
2. Define release thresholds with owners before publishing service commitments. Surface degraded coverage when thresholds are missed. Route health warnings independently of the failed path.

**Testing strategy**

1. Load-test a noisy tenant beside a low-volume tenant. Inject queue backlog, throttling, regional loss, database contention and worker termination. Measure p50, p95, p99, failure rate and recovery time.
2. Compare against the approved thresholds and a receipt ledger. Reject data loss, unbounded retries or starvation. Verify a health signal still arrives during ingestion failure and clears only on fresh proof.

### AR-405 · Rehearse deployment and recovery

**Planned** · AR-108, AR-308, AR-404 · Operations

As a release engineer, I want a reversible rollout so a faulty Realtime release cannot interrupt existing scan alerts.

**Acceptance criteria**

1. Gate ingestion, evaluation, handoff, delivery and writes independently. Sequence compatible schema and worker versions. Keep scan-only behaviour available and require an explicit tenant rollout decision.
2. Provide pause, drain, restore and rollback procedures. Preserve the receipt ledger, evidence and delivery states. Never allow old workers to bypass new mute or permission checks.

**Testing strategy**

1. Upgrade a populated database, inject failure at each stage and return to the last safe build. Compare schema, counts, access denials and outstanding jobs. Check that no uncertain delivery is retried.
2. Run a monitor-only canary with test recipients. Switch off live processing while scans continue, restore service and reconcile. Sign off the recovery timings and the exact build and configuration tested.

### AR-406 · Keep live tenant acceptance independent

**Live pending** · AR-401 through AR-405 · MT-012 pending

As a release approver, I need independent evidence from two real customer environments before making a live isolation claim.

**Acceptance criteria**

1. Keep synthetic results in a separate record. Live execution requires a second authorised AWS sandbox alongside p1 and two designated GitHub test repositories. The present authorisation covers synthetic organisations only.
2. When authorised, bind each organisation to its own account, repository, roles and test sink. Prove positive and negative paths in both directions. Require a named reviewer and independently recorded decision.

**Testing strategy**

1. Prepare a repeatable synthetic rehearsal with swapped IDs, stale sessions, revoked credentials and queued operations. Verify denied paths have zero side effects and retain a redacted test matrix.
2. Future live gate only. Check distinct identities, authorised controls, cross-tenant denials, destinations, cleanup and evidence hashes on the same commit. Missing access or evidence leaves MT-012 pending.

## Milestone 5 · Review writes separately

**Security and account owner** — Require action-specific approval, verified isolation, safe execution, independent validation and a tested reversal. Keep all customers in monitor-only mode until their own gates pass.

### AR-501 · Define a reversible action catalogue

**Approval required** · AR-301, AR-406 · Design review

As a security owner, I want each proposed automatic change reviewed independently so enabling one action cannot grant permission for another.

**Acceptance criteria**

1. Default every account and action to monitor only. Catalogue the exact control, resource scope, required reads and writes, preconditions, expected result, impact, inverse and independent verifier.
2. Exclude actions without a safe inverse. Keep restoring security logging under operator control where an inverse would disable logging. Remediation Engineer remains patch-only and cannot execute changes.

**Testing strategy**

1. Validate catalogue entries against an allowlist and versioned schema. Reject wildcards, missing evidence, absent inverse, stale approvals and unsupported resource types. Test model-generated proposals as untrusted inputs.
2. Review one reversible synthetic change and one unsafe reversal with an account owner. Confirm the unsupported option cannot be enabled through the API, UI, event payload or replay path.

### AR-502 · Separate remediation authority

**Approval required** · AR-401, AR-501 · Authorisation

As an account owner, I need explicit, revocable consent and a dedicated role for each approved action so ordinary scans remain read-only.

**Acceptance criteria**

1. Require authenticated opt-in tied to the organisation, verified account, region, action version, resource constraints, approver and expiry. Enforce the dedicated trust binding and a separate execution path.
2. Scan, ingestion, alert delivery and chat credentials must have no mutation path. Revocation, a changed trust binding, stale policy or missing owner immediately prevents a new execution claim.

**Testing strategy**

1. Test role separation with policy fixtures and a mock credential broker. Try swapped tenants, a scan role, an expired grant, the wrong region, a changed action hash and a disabled account.
2. Before future live activation, inspect the effective role in an approved sandbox. Prove read-only principals cannot request execution. Revoke consent with an action queued and verify zero changes.

### AR-503 · Preview the exact intended change

**Approval required** · AR-501, AR-502 · Dry run

As a reviewer, I want to see the exact before and after state, evidence and rollback implications before permitting any change.

**Acceptance criteria**

1. Generate a read-only plan bound to the exact resource, policy version, current state hash, issue occurrence and approved action version. Show affected controls, blast radius, verification and rollback limits.
2. Require active failure, complete evidence, current authorisation and an unmuted issue. Invalidate a plan on expiry, drift, resource replacement or any changed approval. Never execute a dry run.

**Testing strategy**

1. Snapshot-test a valid diff and redacted audit entry. Vary scope, state, timestamp, evidence completeness, policy and recipient permissions. Check that sensitive configuration is absent from notifications.
2. Change the resource after preview. Verify a stale plan is rejected and a new review is required. Confirm the plan, assistant chat and unapproved proposals produce zero write calls.

### AR-504 · Claim and execute an action at most once

**Approval required** · AR-306, AR-503 · Execution

As an operator, I want a strictly bounded action protected from duplicates, mutes and concurrent edits so retries cannot cause repeated changes.

**Acceptance criteria**

1. Reserve one durable action per approved occurrence, target and version. Immediately before dispatch recheck policy, role, consent, current resource state, mute and stop switch. Cancel on uncertainty or drift.
2. Record dispatch separately from confirmation. A timeout after dispatch requires reconciliation through a current read. A self-generated event links to the action and cannot trigger a loop.

**Testing strategy**

1. Race two workers, duplicate events and a paused queue. Inject a mute after reservation, revoke consent and change the target. Require zero writes for cancelled cases and one for the eligible case.
2. Crash before and after the mocked provider call. Simulate an ambiguous response and a self-generated event. Verify no blind retries, retained evidence and explicit operator escalation for uncertainty.

### AR-505 · Verify the result and protect rollback

**Approval required** · AR-303, AR-504 · Recovery

As a responder, I want independent confirmation and a safe reversal path so a failed fix cannot overwrite a subsequent customer edit.

**Acceptance criteria**

1. Compare a fresh scoped read to the expected state and rerun the matching control. A successful request alone cannot resolve the issue. Store the outcome and any remaining exposure.
2. Permit an approved inverse only when the target still matches the action’s recorded post-state. Respect current mute and authorisation. Stop on conflicting changes, incomplete evidence or an unsafe inverse.

**Testing strategy**

1. Exercise success, delayed convergence, failed verification, partial application and a conflicting manual edit. Verify the last case leaves the customer’s change intact and opens manual review.
2. Use a synthetic reversible fixture to apply, verify, revert and verify again. Simulate failure during rollback and permission removal. Expect one escalation with linked before and after evidence.

### AR-506 · Gate activation and emergency stop

**Approval required** · AR-405, AR-406, AR-505 · Release decision

As a release approver, I need a separate decision for each customer and action with a reliable stop mechanism and an independent audit history.

**Acceptance criteria**

1. Require signed-off scope, test evidence, a named operations team and backup, current consent and a bounded rollout. Keep the action unavailable until all gates are met, including independent live isolation.
2. Provide tenant and service-wide stop controls. Stop new claims and pending changes, reconcile any in-flight result and preserve monitoring. Expiry or a material version change returns the action to review.

**Testing strategy**

1. Drill a stop during backlog and active dispatch. Confirm other tenants remain monitored, pending writes cease, in-flight outcomes are reconciled and the change history is preserved.
2. Require separately authorised live rehearsal, verified reversal and independent review before activation. Record the build, policy, evidence, decision and expiry. A monitor-only release never grants write authority.

## Review scenarios and open decisions

| Cases | What to retest | Stories |
| --- | --- | --- |
| T01–02 | Unsupported sources, channels and omitted filters | AR-104 / AR-304 |
| T03–04 | Missing coverage and unrelated partial scans | AR-105 |
| T05, T09–10 | Deletion, read status and exact evidence links | AR-108 / AR-307 |
| T06, T12 | Repeated scans and overlapping rules | AR-302 / AR-304 |
| T07–08 | Cosmetic edits and recipient verification | AR-102 / AR-101 |
| T11, T15 | Catch-up limits and activation time | AR-106 / AR-102 |
| T13–14 | Late mutes and loss of creator permission | AR-103 / AR-107 |

These decisions affect release acceptance. The defaults below keep unapproved behaviour unavailable.

| Decision | Working position and remaining question | Stories |
| --- | --- | --- |
| Coverage depth | Classify every global operation. The owner must decide which activity-only outcomes qualify. Unapproved gaps block readiness. | AR-203 / AR-206 |
| Location and visibility | Keep raw evidence local. Confirm allowed summary destinations and any team-level resource restrictions within a shared provider before expanding access. | AR-107 / AR-402 |
| Overlapping rules | Keep distinct rule intent. Decide whether recipients get one immediate message per rule or a consolidated message with authorised reasons. | AR-304 / AR-308 |
| Mute duration | Continue to record evidence age. Agree whether mute pauses escalation timers and who receives the expiry review. | AR-306 |
| Reliability and retention | Agree maximum delays, allowed recovery windows, evidence lifetime and scale limits. Measure before publishing any commitment. | AR-402 / AR-404 |

**MT-012 live acceptance remains pending.** No live cross-customer or cloud-write approval is implied by this backlog.
