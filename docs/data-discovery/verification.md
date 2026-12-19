# Local verification and activation gates

12 December 2026 · Initial pilot base `eb56646ca9fd9678120f3fe20771f0a60641a4bd` · worktree `codex/data-discovery`

This is an implementation review record. No AWS deployment, real customer access, native service activation, external ticket or production approval occurred.

The draft PR integrates with Hunter `9e959fb30dc27ccbecaaafe30ca5c300d3ab4349`. The unreleased discovery migration now follows the Threat Modeller migrations as `0111_data_discovery`.

## Guided Rule Builder Review · 18 December 2026

The [guided editor](custom-detectors.md) was reviewed on the existing EC2 development instance in the detector branch working tree based on `80bb2d9fe7682860ddced3613fa1bf09d0a7dc76`. Cases D29 and D30 used fictional identifiers and phrases.

| Check | Evidence |
| --- | --- |
| Discovery API | 165 tests passed across the seven Discovery suites with a disposable PostgreSQL database. Coverage includes configuration permissions, private responses, Unicode positions, ambiguous descriptions and retesting on publication. The environment reported two existing dependency deprecations. |
| Additional draft checks | A separate synthetic exercise passed 294 cases covering widths 1–32, three character types, two prefixes, numeric Luhn checks, keyword lists and rejection of unsupported requests. These examples measure specific behaviors, not general language or detection accuracy. |
| UI | 19 unit and 33 Chromium integration tests passed. The tests cover tenant and user changes, malformed positions, replacement of pending edits, active options, escaped text, invalidation of approval and selection of a revision for a scan. Scoped TypeScript, ESLint, Prettier and Ruff checks passed. |
| Browser walkthrough | The rendered editor used a synthetic application session and a test adapter to the Python classifier and evaluator. All four templates and three suggested descriptions produced matching and non-matching examples at 320 px. A 512-character line and an emoji before two matches passed. Reviewed screenshots at 390 and 1160 px and checked keyboard focus from testing to approval. |

The test adapter bypasses deployed authentication and network transport. No customer content was accessed. The full platform release build, signed-in staging workflow, S01–S10 and MT-012 remain separate checks.

## Custom detector review · 18 December 2026

The [custom detector branch](custom-detectors.md) builds on `defae225be9c10bb927577e5559a312aaef795ce`. The following checks used the branch checkout on the existing EC2 development instance and synthetic fixtures.

| Check | Evidence |
| --- | --- |
| Discovery API | 128 passed against disposable PostgreSQL. The tests covered configuration rights, encrypted revisions, request replay, disabled schedules, worker compatibility, Supabase column counts and row-level security. Migration 0130 matched the models. |
| Restricted database | Two synthetic organisations and six concurrent jobs across the three Agents passed. Deleting one organisation removed its detector library and preserved its neighbour. The startup check rejected separate unintended identity grants on findings and detector revisions. |
| Scanner | 73 passed. The 2,880-record built-in benchmark matched the frozen aggregate report byte for byte. Custom rules have separate positive and negative examples. The built-in benchmark does not measure the accuracy of customer-created rules. |
| Signed protocol | Both offline contracts passed with the candidate source mounted into existing dependency images. One manual S3 and one scheduled Logs exercise included synthetic email and custom identifier detection, masked callbacks, retirement and retained history. AWS and transport were simulated. |
| Editor and selection | 17 unit and 30 Chromium integration checks passed. A separate keyboard and screenshot review covered the editor at desktop and 390 px mobile widths. The UI exercised synthetic responses. Scoped TypeScript, ESLint and Python checks passed. |

These checks do not replace a packaged release rehearsal, the full platform regression, live AWS acceptance S01–S10 or MT-012. No real content was scanned.

## Runtime automation review · 13 December 2026

The [operator runner](runtime-automation.md) builds on [scheduling and console setup 69039187](https://github.com/tommycharade/Ostya-hunter/commit/6903918726116258d59388fe9dd0c8c842dab71b). Cases D22–D24 were exercised on the existing EC2 instance using generated reviewers, synthetic resources, disposable databases and AWS doubles. No live AWS operation, new permission or deployment took place.

| Area | Evidence |
| --- | --- |
| Control plane | 160 focused API, Discovery, Agent and deletion tests passed. These include separate approvals, account and tenant checks, replays, wrong templates, rollback, lost responses, physical ID replacement, failed IAM reads, outstanding tasks, role reappearance and elapsed session time. The two existing Python dependency warnings remain. |
| Worker | Two packaged scanner journeys passed, one manual S3 and one scheduled CloudWatch. Both included creation, verification, handoff, bounded access check, synthetic email detection, retirement and retained history. Additional offline checks validated the recorded requests against the installed AWS SDK input models. |
| Isolation | The separate restricted-role PostgreSQL harness passed with two tenants, concurrent work across all three Agents, deletion, neighbouring data and rejection of an unintended database grant. No new database migration is required. |
| UI | 13 unit and 23 Chromium checks passed. A separate 375 and 1440 pixel layout and keyboard review checked pending removal, restricted visibility, session wait, verified removal and creation or failure states. TypeScript, changed-file ESLint, Ruff and formatting checks passed. |

The full release regression, independent platform signer and runner integration, observed IAM enforcement, real elapsed session expiry, billable resource lifecycle, actual customer console actions, S01–S10 and MT-012 remain open. The synthetic clock accelerated the quiet period. Temporary test infrastructure was local to the existing EC2 host.

## Scheduling and console handoff review · 13 December 2026

The [scheduling and console handoff changes](scheduling.md) build on [managed runtime ee4df290](https://github.com/tommycharade/Ostya-hunter/commit/ee4df290f9e2a514effe5dd956447418591702dd). The EC2 checks used disposable databases, synthetic fixtures and local AWS substitutes. This is the D19–D21 review. No new live AWS work was performed.

| Check | Result |
| --- | --- |
| Focused API, isolation and deletion | 138 passed on a fresh test database. The pinned inline timer handler delivered to Django through a simulated transport. Wrong keys, drift, stale revisions, repeated slots, pause, resume, limits, overlap and lost permission were exercised. Two existing dependency warnings remain. |
| Packaged worker contract | Both passed. A simulated S3 manual run and a scheduled log run each followed an explicit handoff and probe. Duplicate delivery yielded one log job. Both scans published synthetic email matches after task confirmation. |
| Migration and isolation | No model drift. Upgrade from 0118 through 0123 retained history, an existing Agent policy and ten tables with forced row security. Separate restricted-role tests passed for two tenants, concurrent Agents, deletion and grant drift. |
| UI | 13 unit tests and 22 Chromium tests passed. Additional component checks covered the combined Sources tab, tab focus, session renewal, private download and 375 and 1440 pixel layouts. TypeScript and changed-file ESLint passed. |
| Worker and templates | 47 scanner tests passed. The 2,880-record synthetic benchmark and 96-case challenge matched their baselines, with no observed false positives or misses. Ruff passed. Both template copies matched. Five rendered variants and two infrastructure templates passed cfn-lint. |

This targeted run leaves the full platform release regression, real console setup, actual IAM and KMS enforcement, timed AWS deliveries, live task cancellation, cost and cleanup checks open. No synthetic result promotes S01–S10 or MT-012.

## Managed runtime review · 13 December 2026

The [managed runtime](managed-runtime.md) builds on the separately published [onboarding commit](https://github.com/tommycharade/Ostya-hunter/commit/a54b6ba93561c8b4a75535973950ea3bd22592a6). Review D15–D18 alongside D01–D14. The verification boundary is disposable EC2 containers, synthetic credentials, local classification, fake AWS responses and Django HTTP handlers. The encrypted callback route travels in a header. Release verification, worker execution and live infrastructure acceptance are independent gates.

The earlier two-group CloudWatch import exercised a one-off path. It cannot establish managed execution or positive live detection. Live S3 and CloudWatch fixtures, end-to-end scheduled execution, effective access and revocation, network restrictions and operational acceptance are outstanding. S01–S10 and MT-012 remain pending. No public environment change is authorised by this record.

## Original pilot candidate

The [strategy](testing-strategy.md) and [matrix](test-matrix.md) define separate integration and pilot decisions. The following results supersede the initial local counts below. The worker under test is commit `d88f7eed9`. The independent synthetic inputs and scoring contract were frozen at `5d8bc7a67` before the detector change. The [v2 image record](local-image-v2.json) binds the inputs, report hashes and local image digests. No live cloud service was used.

| Cases | Observed result |
| --- | --- |
| D01–D04, D09, D13 | 78 PostgreSQL tests passed across Discovery, architecture snapshots, agent jobs and task views. Two dependency deprecation warnings. Includes cross-tenant cancel and verification denial, signed messages outside the time window, and inconclusive negative scans after failed tasks, time limits, throttling, byte limits and empty sources. |
| D05–D08, D10 | 37 worker and evaluation tests passed. The Linux amd64 worker passed a cold start with networking disabled, a read-only filesystem, two CPUs and 8 GiB of memory. The packaged benchmark matched the local Python report byte for byte. |
| D11–D12 | Five new Chromium tests passed on access, validation, overlapping jobs, budget conversion and historical scheduling. Existing assessment and resource drawer tests cover disclosure of unknown coverage. The previous branch's full UI rerun passed 4,388 unit tests and 402 browser tests. |
| D14 | See the initial migration and template results below. An upgrade with retained history on the eventual combined release still needs rehearsal. |
| S01–S10 | Pending. Local checks leave the live authorization, operational, performance and user acceptance decisions open. |

### Matched Comparison

The independent synthetic corpus contains 2,880 distinct records, balanced by class, format and polarity. Both images extracted all records. The evaluator requires the exact label, ordinal field path and Unicode start. See the full [original scores](benchmark-v1.json) and [revised scores](benchmark-v2.json) for counts, diagnostic strata, intervals and error IDs. The two report filenames identify detector versions. Both use the identical `mixed-records-v1` corpus.

| Class | Positive and negative opportunities | Original precision and recall | Revised precision and recall |
| --- | --- | --- | --- |
| Email | 240 each | 50.16% and 66.67% | 100% and 100% |
| UK National Insurance number | 240 each | 100% and 100% | 100% and 100% |
| UK postcode | 240 each | 100% and 100% | 100% and 100% |
| International bank account number | 240 each | 100% and 100% | 100% and 100% |
| Payment card | 240 each | 100% and 100% | 100% and 100% |
| Customer ID with LAB prefix | 240 each | 100% and 100% | 100% and 100% |

The original email detector produced 160 true positives, 159 false positives and 80 misses. A wrong offset records an extra and a miss. The new profile recorded 240 true positives without extras or misses. The nominal Wilson interval for each perfect 240-of-240 result is 98.42% to 100%. Templates, shared structures and synthetic checksum examples limit what these intervals imply for real inputs. All classes remain experimental. This set is independent of the previous generators, with programmatic labels from the development team. It lacks external annotation and representative customer data. Future tuning requires a fresh holdout.

The [revised 96-case result](challenge-v2.json) records eight correct email hits and no extras or misses versus the [original result](challenge-v1.json). The separate original 2,400-case generator retained identical per-format counts. The historical suites now serve as regression checks.

### Automated Checks

The [current benchmark](benchmark-v2-ordinal-v2.json) comes from the packaged worker in [run 49169505244](https://github.com/tommycharade/Ostya-hunter/actions/runs/49169505244). The only difference from the historical v2 report is the parser identifier, `utf8-ordinal-v2`. The input hash, thresholds and results for all 2,880 records are identical. The earlier reports remain tied to their original images.

The [scanner workflow](../../.github/workflows/ostya-data-scanner.yml) checks locked dependencies, worker tests and both historical suites. It builds the image locally on the runner and runs the network-isolated cold start and benchmark. A class below the threshold, input hash mismatch, missing extraction or difference from the reviewed report fails the run. Review the aggregate evidence artifact on failure. Investigate the changed inputs or detector before approving a new reference. Do not regenerate the reference simply to pass CI.

Run the [matrix commands](test-matrix.md#reproduction) locally. For the image comparison run the following in `services/data-scanner` after building the candidate image. Use the same three read-only evaluation files with the recorded historical image for the baseline. The original exits 1 because it misses the email threshold. Retain its report for comparison.

```sh
docker buildx build --platform linux/amd64 --load -t ostya-data-scanner:discovery-v2-local .
docker run --rm --platform linux/amd64 --network none --read-only --cpus=2 --memory=8g \
  -v "$PWD/corpus.py:/app/corpus.py:ro" -v "$PWD/evaluate.py:/app/evaluate.py:ro" \
  -v "$PWD/benchmark.py:/app/benchmark.py:ro" --entrypoint /app/.venv/bin/python \
  ostya-data-scanner:discovery-v2-local benchmark.py > /tmp/discovery-candidate.json
diff -u ../../docs/data-discovery/benchmark-v2-ordinal-v2.json /tmp/discovery-candidate.json
```

## Initial Local Checks

| Check | Result and scope |
| --- | --- |
| PostgreSQL 17, Django test settings | 43 passed with two deprecation warnings across discovery, architecture snapshot and Threat Modeller job tests on the integrated base. The disposable database ran migration 0111. All 43 passed again with the hash-checked Django 5.2.20 wheel on the container path. The previous 5.2.17 API pin was updated for [GHSA-c7wh-8726-4mmj](https://github.com/advisories/GHSA-c7wh-8726-4mmj). A restricted database role exercised same-tenant reads and writes and cross-tenant denial. Django reported no model drift. |
| Application protocol | Includes authenticated registration and role-scoped listing, manual and scheduled replay, a signed workload callback, denial of wrong keys and tenant bindings, a simulated ECS and Step Functions lifecycle, duplicate unit delivery, missing manifest, cancellation, time-bounded log verification, exceptions and exact inventory/design mapping. AWS service clients were substitutes. |
| Worker | 18 passed. Presidio ran locally. Fixtures cover CSV quotation, UTF-8, nested JSON, JSON Lines, overlapping segments, duplicate fields, malformed documents, read limits, version selection, conditional reads, cancellation, changed objects, denied reads, empty intermediate log pages, token loops, duplicate events and the time boundary. |
| UI | Before integrating master, 62 passed in 9 focused Vitest files for the sidebar, resource drawer and discovery assessment. On the integrated branch, TypeScript, ESLint and related unit and browser checks passed in the commit hook. The resource drawer now clears evidence when switching assets. |
| Review checks | The expanded PostgreSQL run passed 72 tests including all task view cases. Three existing architecture task names now explicitly retain the default denial of generic cancellation. TypeScript, ESLint, Prettier and Knip passed. Knip now recognises the milestone Playwright entry and the separate canvas package. The unused-code limit dropped from 542 to 541. |
| Resource drawer and integration | The full unit run passed 4,387 of 4,388 tests and exposed the new link interrupting the external link’s placement. Moving Data Discovery below the external link restored the expected layout. All 12 related tests passed on rerun without changing the assertion. All 402 browser integration tests passed, with a Vite warning for the existing Stripe preload. |
| Browser | Local Next.js with an isolated synthetic fixture, using Chrome DevTools because Playwright MCP's profile was occupied. Inspected 1440 × 900, 768 × 1024 and 375 × 812. Checked the overview, scan form, finding details, tab navigation, focus and Escape return. Mobile controls were corrected after the first pass. Fixture removed. |
| Production UI | `pnpm run build` passed with Next.js 16.4.5, Turbopack, Node 25.2.1 and pnpm 11.25.0 on macOS. The integrated branch build at `c419a9732` passed and returned a 307 redirect for a signed-out request. The standalone build includes the dynamic `/data-discovery` route. Node emitted a `url.parse()` deprecation warning. The release UI container uses a different Node version. |
| Signed-in browser | Before integrating master, ran the standalone server with a disposable PostgreSQL 17 database and local Django test settings. A signed-out request returned 307 to sign-in. Signed in with a synthetic user, opened a seeded S3 finding, loaded its locations, saved a review (200), submitted a scan (202) and requested cancellation (200). A fresh sign-in preserved the review and cancellation request. Inspected desktop and mobile views, including unknown counts and single-match labels. No scheduler, cloud task or stop reconciliation ran for this request. |
| Linux image | Built and loaded `ostya-data-scanner:discovery-local` for Linux amd64. The cold-start worker test and all 2,400 examples passed with a read-only root, user 65532, networking disabled, two CPUs and an 8 GiB memory limit. |
| Infrastructure | cfn-lint 1.51.0 exited 0 on the three templates for eu-west-2. No live service validation. |
| Formatting | Ruff on the new worker and API modules and Prettier on the changed UI. |

Reproduce with a disposable test database and repository dependencies. From `api/src/backend` run `python -m pytest -q api/tests/test_discovery.py api/tests/test_architecture_snapshots.py api/tests/test_threat_agent_jobs.py --create-db`. From `ui` run `pnpm run typecheck` and `pnpm test:unit data-discovery app-sidebar resource-details-sheet`. From `services/data-scanner` run `uv run --locked python -m pytest -q` and `uv run --locked python evaluate.py`. From the repository root run `cfn-lint -r eu-west-2 -t infra/data-discovery/*.json`.

## Offline worker verification

Run from `services/data-scanner` with Docker. The test script runs through the image's Python interpreter and calls the worker entry point. It substitutes task metadata, STS, S3 and the HTTPS receiver. It verifies callback signatures, checks for the synthetic email and object key in outbound messages, and rejects DNS or socket connection attempts.

```sh
docker buildx build --platform linux/amd64 --load -t ostya-data-scanner:discovery-local .
for script in tests/test_offline.py evaluate.py
do
  docker run --rm -i --platform linux/amd64 --network none --read-only --cpus=2 --memory=8g \
    --entrypoint /app/.venv/bin/python ostya-data-scanner:discovery-local - < "$script" || exit 1
done
```

The first cold run detected an attempt to update the public suffix list. The email recogniser now uses the snapshot in tldextract 5.4.0 with networking and disk caching disabled. Include suffix updates in detector requalification. The [local image record](local-image.json) contains the OCI index, Linux image manifest and config hashes, build and test input checksums, template hashes, Python distribution versions and Debian package versions. These identifiers cover the local build only. The original pilot used `uk-english-pilot-v1` and `utf8-ordinal-v1`.

## Hardening evidence

- The controller rejected unobserved workers, another task ARN and the wrong image digest. The signed route rejected a revoked operator. A test with two tenants used real foreign runs and findings and checked both the wrong parent and exact foreign URL. AWS responses were simulated.
- Launch timeout replay reused the original execution. Cancellation between attempts reached a terminal state. Expired leases rejected writes. The controller stopped a timed-out task before finalising partial evidence. Duplicate deliveries had to be identical. Temporary callback errors reused signed message bodies.
- Two simultaneous PostgreSQL connections competed for one remaining tenant slot across distinct bindings. One request succeeded. The other was rejected. Tests covered rolling reservations, configuration errors, disabled expiry, hold, preview, scoped deletion, recent review protection, retained unresolved findings and operational alerts.
- The Linux image was rebuilt after hardening. Its packaged detector agreed with the local interpreter on both data sets. The image smoke test uses synthetic credentials and substitutes the services. No live task identity or production role was exercised.

## Original Detector Evidence

The [synthetic-v1 measurements](synthetic-v1.json) record 2,400 labelled inputs across six classes and four formats. Each class/format pair has 50 positive and 50 negative opportunities. A true positive requires the intended entity and starting offset. Extra results are false positives and a missing expected result is a false negative. The arrays give the point estimate followed by lower and upper Wilson 95% bounds. Each stratum recorded 50 true positives, zero extra hits and zero missed hits. The generator reuses patterns and test numbers, so its nominal intervals do not describe real-world performance. All detectors remain **experimental**.

The input size was 90,980 bytes. Detector construction took approximately 0.25 s after imports and processing took 3.74 s on the development machine. The script reports native process maximum RSS. These numbers exclude task and interpreter startup, AWS calls, callback latency, retries and network costs.

The separate [challenge-v1 results](challenge-v1.json) cover 96 manually labelled, distinct synthetic examples across the six classes and four formats. Run `uv run --locked python challenge.py` from `services/data-scanner`. Each class has eight positive examples and eight lookalikes. The evaluator checks entity and start position. Each literal is scored once. Unlike the first set, these examples are independent of its generator. They are too small for release qualification.

Email returned seven correct hits, two extra hits and one missed hit. Precision was 77.78% and recall 87.50%, below both proposed thresholds. A key followed by an equals sign was absorbed into the local part. One label expected an address after the separator and one expected no address. An offset error counts as both an extra and a miss. The other five classes returned eight correct hits each with no extras or misses. Keep the original labels frozen and use fresh representative cases after addressing the ambiguity.

The worker lock records Presidio Analyzer 2.2.366, spaCy 3.8.11 and en_core_web_sm 3.8.0 (MIT), requests 2.34.2 and boto3 1.42.50 (Apache-2.0). The model wheel SHA-256 is `1932429db727d4bff3deed6b34cfc05df17794f4a52eeb26cf8928f7c1a0fb85`. Preserve the installed licences and notices. Repeat the package inventory and complete licence and vulnerability reviews on the release image.

## Open gates

1. Rebuild the release UI and scanner from a reviewed commit on the target toolchain. Record the signed registry digest, package inventory, template revision, account and source region. The original pilot used an uncommitted worktree. The revised local image has a recorded commit and synthetic results. Release signing remains pending.
2. In an authorised isolated account, test missing and wrong external IDs, role revocation, neighbouring prefix denial, pinned versions, denied KMS keys, DNS, network egress, TLS callbacks, masking and regional routing. Validate real scheduler occurrences, Fargate task identity, digest, timeouts and stop reconciliation. The callback uses per-binding signing keys and an attempt UUID. The independent ECS observation has only been exercised with simulated clients.
3. Exercise interruption before and after individual commits, API outages, expired leases, inventory removal, repeated schedules and concurrent tenants under load. The pilot retries pre-claim launch failure once. Long-lived resume from an interrupted source cursor, automatic backfill of late events and tenant-wide fair scheduling are outstanding. Per-source limits and rolling tenant reservations apply today.
4. Validate precision and recall on independent examples, with representative negative opportunities and enough diversity per class. The proposed 95% precision and 90% recall targets passed on synthetic records. Representative qualification remains open. Contextual names, phone numbers, NHS and driving licence identifiers, secrets, archives, documents and OCR are outside the current detector bundle.
5. Establish measured source load, actual and billable usage, alarm thresholds, retention and removal verification, incident owners and a pilot budget. The operator commands support status reporting and explicit expiry batches. Scheduled cleanup, production dashboards, alert routing and price estimates remain open.
6. Verify signed-in onboarding through a completed cloud scan, user and role revocation, tenant offboarding and protected report access. Only the latest displayed history is exported. Older events remain subject to the operator retention policy. The initial adapter reads available Hunter posture snapshots. Macie and CloudWatch protection report ingestion, customer-account execution, additional source types and continuous pipelines remain future integrations.
