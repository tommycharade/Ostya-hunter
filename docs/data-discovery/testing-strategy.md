# Data Discovery Test Strategy

This plan covers the Hunter pilot for Amazon S3 and bounded historical CloudWatch Logs in a platform account. Use it with the [operator guide](README.md), [verification record](verification.md) and [test matrix](test-matrix.md). It translates the scanner roadmap sections 6.8, 7.4, 9, 11 and 12.1 into reviewable acceptance tests. A successful pull request permits engineering review. Pilot activation is a separate decision.

## Decisions and Ownership

| Decision | Accountable role | Evidence needed |
| --- | --- | --- |
| Integrate a disabled pilot | Hunter maintainer | Review the candidate merge commit, migration chain, API, UI, worker, detector regression results and known failures. Keep bindings disabled. |
| Admit a synthetic staging run | Platform lead and source owner | Approve isolated accounts, region, access boundaries, signed artifacts, allowed data, spend and source-load ceilings, teardown and stop conditions. |
| Admit pilot users | Product owner, security lead and operations owner | Review all applicable matrix rows on the release candidate. Sign the evidence record with actual names, date, scope, exclusions and expiry. |
| Extend support | Detection owner and source owner | Qualify each new format, region, language, customer prefix or connector separately. |

The test lead maintains the matrix and records each result. Security owns isolation and minimization. The detection owner owns ground truth and model changes. Platform operations owns failure exercises, capacity, alerts and rollback. Product owns the user journeys and usability review. Assign named owners before staging. No release approval is implied by this plan.

## Environments and Data

1. **Local and pull request.** Use a disposable PostgreSQL 17 database with row policies, restricted test users in two tenants, mocked cloud clients, headless Chromium and the locked Python 3.12 worker. No AWS keys. Never run destructive test fixtures against a shared environment. Run the commands in the matrix.
2. **Isolated staging, pending authorization.** Use two independent test tenants, distinct source roles, regional workers, one approved bucket prefix and one log group per tenant. Include a neighboring excluded prefix, objects with an unavailable encryption key, one pinned version, masked events and one event on each window boundary. Confirm operator access, a stop owner, approved retention and a rollback image before any reads.
3. **Pilot rehearsal.** Rebuild from the reviewed commit. Record immutable image and infrastructure identifiers. Repeat the end-to-end and operations suites with the intended pilot limits and accounts using synthetic fixtures first. Require fresh results after code, policy, model, trust or infrastructure changes that affect the outcome.

Use fictional records and unique canaries. Keep raw data, values, keys, tokens, event text and secrets out of evidence. Store restricted evidence under the approved retention policy. Share only aggregate counters, scenario IDs and sanitized errors. Stop a run on scope breach, disclosure, uncontrolled cost, unbounded retries or unexpected source impact. Pause schedules, cancel work, verify compute stopped and notify the named owner. Preserve restricted diagnostics for investigation.

## Regression and Integration

- Run the API and UI workflows on the combined branch. Check a fresh install and an upgrade from the current Hunter database schema. Confirm one migration head per app, existing agent job history and schedules unchanged, and no model drift. Recheck after merging concurrent work.
- Run the dedicated scanner workflow on changes to the worker, discovery API, templates, workflow or evaluation evidence. It verifies dependency locking, offline behavior, legacy fixtures and the pinned synthetic benchmark. Inspect the per-class and per-format results even when the overall job passes.
- Exercise the [console and scheduling contract](scheduling.md) with generated keys and synthetic identities. Run the pinned inline Lambda with fake secret and HTTP clients and the packaged scanner with network disabled. Check the role return separately from probe activation. Replay after a budget denial, pause and policy replacement. A real console upload, effective IAM, timed delivery and billed usage require separate approved staging evidence.
- Test [platform automation](runtime-automation.md) with independent generated release and approval keys. Confirm dry runs are offline and only the signed resource can be mutated. Simulate a lost response, a stack replacement, IAM denial and a reader reappearing during the session wait. Run the packaged contract through provisioning, probing, classification, retirement and evidence preservation. Repeat with the actual named roles, timing, billing controls and failure alerts only in an approved isolated environment.
- Exercise the browser component in Chromium with controlled responses. A separate signed-in staging journey must use the real application, scheduler, workers and database. Test empty, denied, error, loading, partial and success states. Review keyboard operation and narrow layouts.
- Test failure before and after each commit boundary. Correlate source, run, attempt and opaque unit IDs with signed messages, terminal compute state, unique stored units, coverage, findings and measured usage. A retry must never turn missing work into full coverage. The current worker requires a new run after interruption of claimed work.
- Every defect gets a reproducer, regression test where practical, owner and retest result. A cross-tenant read, disclosure, incorrect verification closure, missing evidence or a failed mandatory test blocks the affected release. Document any noncritical exception with scope, owner and expiry. Unexecuted and skipped cases remain open.

## Rule Builder Evaluation

Check [guided rule creation and synthetic previews](custom-detectors.md) with cases D29 and D30 in the [test matrix](test-matrix.md). Start with fictional descriptions and label the expected method, literals, length, character type and options independently of the model. Include unsupported combinations and ambiguous descriptions. Record rejected valid requests, incorrect drafts and accepted unsupported requests separately. Review any draft that drops a condition or broadens a match.

For each accepted draft, test independent matches and near misses as well as the generated examples. Check the highlighted positions against the original text, including a non-BMP character before the first match. Verify template replacement, keyboard focus and narrow layouts. Confirm that descriptions and test examples do not appear in saved revisions, logs or audit events. During approved staging, repeat the workflow with two organizations, change users mid-request and check that only explicitly tested and approved revisions can be selected for a scan.

## Detector Evaluation Protocol

Freeze the corpus fingerprint, supported labels, thresholds and matching rules before evaluating the candidate. Keep the original 2,400-case generator and 96-case challenge as regression sets. The previously observed email failure makes the latter unsuitable as fresh evidence. Use separate examples for development. Do not edit failing labels to improve a score. Once inspected, a benchmark becomes a regression set. Use a new version for the next independent evaluation.

The independent synthetic set covers English text, quoted CSV, nested JSON and multi-record JSON Lines. For each of email, UK National Insurance number, UK postcode, card, IBAN and configured customer ID, require 240 positive and 240 relevant negative opportunities, balanced across formats. Record the customer prefix. Include Unicode context, punctuation, assignments, lookalikes and formatting variations. Repeated patterns and test numbers limit generalization. These are format and checksum tests, with no claim of real ownership, deliverability or allocation.

Count one true positive only for the exact entity, ordinal field path and Unicode start offset in the extracted field. An unexpected or duplicate detection counts as a false positive for the returned class. A missed expected occurrence is a false negative. A displaced hit counts both. Score extraction separately. Require full extraction of all well-formed benchmark inputs and explicit coverage gaps for malformed inputs. A missing class, missing stratum, missing denominator, unrecognized label, changed fingerprint or incomplete benchmark fails the check.

Use unrounded per-class precision TP/(TP+FP) ≥ 95% and recall TP/(TP+FN) ≥ 90%. Report counts and Wilson 95% intervals for each class and format. The smaller format samples are diagnostic. Review regressions in any format, even when the class passes. Language, customer profile, format and detector version are part of the result. Aggregate averages cannot qualify a failed class.

For release, obtain separately authorized representative positives and difficult negatives with independent review by two labelers. Resolve disagreements before opening results. Keep related templates and sources in a single split to avoid leakage. Use at least 200 positives and 200 relevant negatives per advertised class, record each format and profile, and agree thresholds before unsealing labels. Label unsupported or underpowered classes experimental or disable them. No synthetic result alone establishes production accuracy.

## Performance and Recovery

Start with a single approved test source. Measure cold start separately from steady processing. Compare small objects, near-limit structured files, mostly negative, dense matches, empty pages and throttled responses. Repeat at least three times at one worker and again at the approved concurrency limit across tenants. Record input bytes, inspected bytes, delivered log bytes, unique units, calls, retries, wall time, CPU, peak memory, temporary storage, error rates and representative latency percentiles. Separate actual resource use from billable units. Calculate regional compute, transfer, storage, logging and API charges using prices recorded on the test date.

Before load testing, record approved latency, source request rate, maximum spend, alert destination, retention, recovery time and recovery point targets. Missing targets block that exercise. Stop at the first exceeded limit. Check whether the admission controls reject excess requests without double charging replays. Rehearse pausing, cancellation, restoring the prior signed worker and controller, rechecking scope, and revalidating evidence. Avoid reversing evidence migrations on a populated environment.

## Evidence and Handover

Record one row per run, including failures and skips. Use UTC and immutable references. Link only sanitized output. Preserve prior attempts when retesting.

| Field | Required record |
| --- | --- |
| Candidate | Git SHA, base SHA, migration, template hashes, worker digest and signature verification, lock hash, model, parser and profile |
| Context | Environment, masked account reference, region, roles, approved limits, fixtures and corpus hashes |
| Execution | Matrix ID, owner, UTC start and finish, command or workflow link, expected result, observed counters, evidence link |
| Disposition | Pass, fail, blocked or skipped, reason, severity, defect owner, deadline, retest reference and exclusions |
| Closure | Confirm disabled schedules, stopped tasks, expired access, fixture cleanup and evidence retention. Record reviewer decisions and residual risks. |

Review [open gates](verification.md#open-gates) and all pending matrix rows before activation. Native evidence ingestion, customer-account workers, databases, archives, optical character recognition and continuous streaming remain outside this pilot.
