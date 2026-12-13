# Alerts milestone 1 verification

This record covers AR-101 through AR-108 on EC2. The branch is `codex/alerts-hardening` in Ostya-hunter, based on PR #32 at `43cc9b9b923954c945189821744a88527fb316c0`. The authenticated [Alerts preview](https://ostya-hunter-threat.tommooney.co.uk/alerts) and [inbox](https://ostya-hunter-threat.tommooney.co.uk/alerts/inbox) use a separate database from the public site.

## Scope and safeguards

* Atlas Sandbox and Birch Sandbox supplied the two synthetic organisations. The tests used synthetic completed scans and a verified address with a disabled login. They did not scan or modify a cloud account.
* The preview email transport stayed off. The delivery tests replaced the sender with a recording mock. A successful mock proves the dispatch decision. It does not establish SES or mailbox delivery.
* Both preview upgrades started with a queue check and a restorable database snapshot. The previous worker stopped before each migration. Runtime grants and enforced row-level security were checked on all three Alerts tables.
* On a disposable PostgreSQL database, a legacy rule, evaluation and notice survived migrations 0120 → 0125 → 0120 → 0125. The model drift check found no changes. Downgrading discards newer fields. Take a backup before a rollback.

## Evidence by story

| Story | Exercise | Result |
| --- | --- | --- |
| AR-101 | Create an alert as Atlas, selecting a verified member and a pending member. Remove the verified member's provider access before one dispatch. | Three scans produced six inbox entries, three per member. Only the verified, authorised, unmuted case reached the mock sender. |
| AR-102 | Save a new description from the editor while all six jobs are queued. Claim each twice. | Exactly one eligible send. The original alert title and counts survived. Policy changes and restoration, including recipient changes, invalidate older jobs in the automated suite. |
| AR-103 | Mute a result after enqueue. Retry with the same finding references. Open the originating inbox and request each link as Birch. | Five jobs were suppressed across pending verification, lost access and mute cases. Atlas retained all three original counts. Birch could access none of the three notices. |
| AR-104 | Seed from Findings with critical severity and a single scan. Attempt unsigned, changed and cross-organisation approvals. | The API refused invalid requests. After review, the browser saved only the recurring critical filter. Its test result and the saved rule both returned ten matches. The acknowledgement token was not persisted. |
| AR-105 | Compare a provider without scans to a baseline followed by an unrelated targeted pass. Ask for London and global results when only London is present. | Birch reported Not evaluated. Atlas retained two failures from the baseline. Missing global evidence produced Partial coverage. Tests also cover an access-denied observation and a later pass on the same identity. |
| AR-106 | Recover one eligible scan from three days ago. Attempt a foreign recovery and an expired window. | The operator selected a one-minute UTC window and recovered one evaluation with one notice. No gap remained. Neither invalid request was accepted. The API restricts recovery to seven days per request within the last 30 days. |
| AR-107 | Convert a rule using a named role, authorised backup and one provider. Race two transfers against a separate rule. Remove and restore the backup's permission. | One concurrent transfer committed and the other was rejected. The affected shared rule became degraded until permissions were restored. The server also rejects attempts to broaden the grant. |
| AR-108 | On a ten-failure scan, open a rule limited to one check. Transfer it, mark it read, archive it and request the saved notice again. | Exactly two matching findings were available. Each opened its own synthetic bucket. The archived rule stopped appearing in active rules. A repeated read left delivery and read time unchanged. Birch was denied before and after archive. |

## Reproduction

1. Use an isolated preview with a separate PostgreSQL database, row-level security, no external delivery and two synthetic tenants. Choose one provider in Atlas. Leave Birch without completed scans.
2. Run the complete Django suite against a fresh test database. Include `test_alerts.py`, `test_alert_milestone.py`, `test_alert_review.py`, role tests and the worker tests. The 15 original review scenarios now live in the repository.
3. Run the unit and Chromium integration projects in the UI workspace. Preserve the sibling `permissions` directory for the CloudFormation link contract. Build the production UI, check TypeScript and run Ruff, ESLint and Prettier on changed files.
4. With an Atlas browser session, perform the journeys above. Request the same URLs from a Birch session. Confirm that a signed-out browser is redirected and the API refuses unauthenticated calls. Check desktop, tablet, phone and keyboard navigation.
5. Compare API and UI source trees to the running images, and check the watcher uses the same application code as the API. Remove the temporary rules, synthetic account and scan evidence. Keep the earlier preview data.

## Continuity and UI checks

The same shared rule was exercised against a full scan, a label edit while queued, a mocked send and a narrower scan. The unrelated observation preserved the original failure. After the synthetic creator lost membership, two reconcilers ran against a new scan. One evaluation and one authorised inbox notice were recorded. The departed member could no longer read notices.

The desktop, tablet and phone checks used Playwright Chromium at 1440 × 900, 768 × 1024 and 375 × 812. Keyboard focus was visible on the recovery action. The first mobile run found an off-screen footer. The editor now scrolls within the viewport. On retest the Create button was disabled before review, cancellation closed the editor, Test returned ten failures and the confirmed rule retained the same selection. Both exact links still opened the correct findings after archive.

After losing the backup, the ownership form originally allowed an invalid submission. Three failing regression cases demonstrated the problem. A removed team, backup or provider now disables the update. Two additional tests cover scope restrictions and UTC recovery over midnight.

## Regression results

| Suite | First full run | Follow-up |
| --- | --- | --- |
| Django API and workers | 4,160 passed, one failed, one unexpected pass | Full rerun after fixture correction passed 4,161 with one unexpected pass and no failures |
| UI unit | 4,488 passed and one failed | All 24 tests in the affected file passed. All 63 Alerts cases and five additional ownership and recovery cases passed in focused runs. |
| Chromium integration | 406 passed and one timed out | Both complete browser files passed on rerun, 57 cases in total. |

The UI results combine the full runs with focused retests. No failure remained unresolved. The subsequent change to the ownership selector was verified with the five new cases, production build, lint and authenticated browser. The entire UI suite was not restarted after that final adjustment.

### Notes on the test environment

* Django initially failed a permission-state assertion on the PR #32 fixture. The all-permissions role omitted Manage Alerts. Only the test fixture was changed. The full suite passed on rerun with 4,161 passes and one unexpected pass. The run also emitted 196 warnings.
* The full integration run passed 406 of 407 Chromium cases. A graph node was outside the viewport during the Attack Paths rapid-click check. Both affected browser files passed on rerun, all 38 Attack Paths tests and all 19 Alerts tests. No graph code or assertions changed.
* The full UI unit run covered 4,489 tests in 574 files. Of those, 4,488 passed on the first run. The unit runner initially lacked the sibling CloudFormation template directory. Making that directory available from the same checkout made all 24 URL contract tests pass. The focused run passed all 87 cases in Alerts and URL contracts. The later five ownership and recovery cases also passed.
* No production release, real outbound email, Realtime feed or automated cloud response was exercised. MT-012 still requires an independent live tenant test. Synthetic tenant results do not satisfy that gate.

## Preview identity and cleanup

| Component | Build |
| --- | --- |
| API and watcher | `arm1-3926345ae07a` · `sha256:ff602ecd016a0aa299e1f05dae902da835c165f9712b8acdd7228798a9e93241` |
| UI | `arm1-d375418f2e4d` · `sha256:2652de0745b46fed18538cd52e0c822eeb197a844c9813813df4a760efdc7f1a` |
| Database | `0125_operations_alertnotice` · rule schema 1 |

EC2 ran the final API and watcher from the same image. The API's application files and the entire UI matched the build inputs. Two test-only backend changes followed the image build. They added the permanent review suite and corrected the all-permissions fixture. The final UI build passed production compilation and TypeScript. Ruff, ESLint, Prettier and Git whitespace checks passed for the changed files.

The signed-out API returned 401. The preview redirected Alerts, Inbox, Data Discovery and Agents to sign-in. The final phone-width check showed the unassigned backup, blocked Update ownership, then accepted an authorised replacement and recorded the transfer. The archived notice remained restricted to Atlas. The fixture cleanup removed eight synthetic rules, nine scans, 27 findings, ten resources, the temporary role and its verified test user. Both synthetic organisations returned to zero rules, scans and notices, with their two pre-existing resources each. The old fixture link then returned the unavailable-evidence message.

## Screenshots from the authenticated preview

All four captures use synthetic data. The temporary fixtures have been removed.

| Viewport | Review step |
| --- | --- |
| Phone, 375 × 812 | [Review an omitted scan filter before saving](screenshots/alerts-m1/review-phone.jpeg) |
| Phone, 375 × 812 | [Choose a replacement for an unavailable backup](screenshots/alerts-m1/transfer-phone.jpeg) |
| Tablet, 768 × 1024 | [Recover a missed evaluation in UTC](screenshots/alerts-m1/restore-tablet.jpeg) |
| Desktop, 1440 × 900 | [Follow the two original matches after archive](screenshots/alerts-m1/archived-evidence.jpeg) |
