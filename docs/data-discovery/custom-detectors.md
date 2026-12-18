# Custom Data Discovery detectors

A detector adds an organisation-specific match to the existing local Presidio checks. It does not change the source's access, scope, sampling, time window or budget. Rules work with the S3, CloudWatch Logs and Supabase Postgres paths. No scan is necessary to test a rule.

## Build and test

1. Under **Data Discovery → Detectors & policies**, select **Create detector**. Give it a descriptive name and a classification such as Confidential. Both labels appear in results and policies. Never include secrets or personal data in labels.
2. Choose a method. For example, use **Identifier format**, prefix `EMP-`, digits and length 8. Add context or exclusions to reduce false positives.
3. In **Synthetic examples**, enter one fictional example per line. With the default rule, `EMP-12345678` should match and `EMP-123` should not. If the context is `payroll`, try `payroll EMP-12345678` and `other EMP-12345678`.
4. Select **Test rule**. The API accepts up to 12 examples of 512 characters each, processes them in memory and returns only counts. Plain-text previews have no structured field names. Editing clears test results and approval. The server repeats the test before publication and requires both a match and a non-match for enabled rules.
5. Review the results, confirm and publish. In **New scan**, choose up to eight enabled detectors. The same selection applies when saving an hourly or daily schedule. The scan policy's treatment of identifiers applies to the added matches as well. Classification is a descriptive label.

## Matching rules

| Method | Behaviour and limits |
| --- | --- |
| Identifier format | Optional literal prefix up to 32 characters, then 1–32 digits, letters or alphanumeric characters. Total width 3–64. Optional Luhn check on the digits after the prefix, minimum two digits. |
| Exact word or phrase | Literal 2–64 character phrase with word boundaries. |
| Keyword list | Up to 32 literal entries, one per line, each 2–64 characters. Longer overlapping entries take precedence at the same offset. |
| Starts with / Ends with | A 2–32 character literal plus 1–64 token characters on the other side. Tokens include word characters and `@ . + -`. |
| Fixed-width regex | Case-sensitive subset, input up to 160 characters and match width 3–64. For example `[A-Z]{3}-[0-9]{8}`. Only recognised atoms and exact repeats are compiled. |

The fixed-width grammar accepts literal ASCII letters, digits, space, underscore, hyphen, @, colon and slash. It also accepts `\.`, `\-`, `\_`, `\d`, `[0-9]`, `[A-Z]`, `[a-z]`, `[A-Za-z]`, `[A-Z0-9]` and `[A-Za-z0-9]`. An atom may have an exact count such as `{4}`. Outer `\b` markers are optional. Groups, wildcards, lookarounds, alternatives, backreferences and variable repeats are rejected.

Other methods ignore case. A context term must equal a supplied field name or occur in the 64 characters before or after the match. Any configured term suffices. An exclusion must equal the whole match. Both lists ignore case and accept up to 16 terms of 1–64 characters each. The UI separates terms with commas. A custom score of 1 denotes a deterministic rule match. It does not estimate the probability that a record is sensitive.

## Access and revisions

Discovery access and existing platform permissions still apply. Editors with configuration rights can test and publish. Scan operators see enabled labels and version IDs only. Finding viewers can see the policy's labels. Keep examples fictitious, even for private test runs. Do not enter lists of real personal identifiers.

Each organisation can create up to 50 detector families. Editing or restoring a version creates a new revision. Reload after conflicting edits. The API encrypts definitions with the application encryption key and binds them to the tenant and revision metadata. PostgreSQL applies row-level security. The publication audit event does not include samples or expressions.

A scan stores selected revision IDs, engine version and display labels. Existing schedules retain their selections across edits. To adopt a new version, save a new policy. Disabling a family prevents new work and claims with its revisions while disabled. Cancel already running work separately. Re-enabling can allow previously pinned work to run again. Review existing schedules before restoring access. A paused policy with a superseded version may need to be replaced before resuming.

## Verification and rollout

The worker advertises `rules-v1` when claiming a job. Only selected definitions travel to the authorised worker. The recognisers are scoped to the job. The result contract accepts only built-ins and the selected custom entity IDs. Findings and column summaries contain no matched text. Existing policies with no custom selection continue to work.

Before release, compare the two evaluator copies using the contract script, run scanner tests including `test_custom.py`, run the Discovery API suites against isolated PostgreSQL and run the Data Discovery unit and Chromium integration suites. Check stale tabs, disabled families, tenant isolation, schedule replay, worker compatibility and masked evidence. Verify keyboard navigation and small-screen layout.

Coordinate a compatible worker rollout and migration `0130_discovery_detectors` before exposing the updated API and editor. Keep access approvals and live acceptance separate. Offline tests do not establish managed execution or authorise live scans.
