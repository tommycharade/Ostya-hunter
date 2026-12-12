# Local verification and activation gates

12 December 2026 · Initial pilot base `eb56646ca9fd9678120f3fe20771f0a60641a4bd` · worktree `codex/data-discovery`

This is an implementation review record. No AWS deployment, real customer access, native service activation, external ticket or production approval occurred.

The draft PR integrates with Hunter `9e959fb30dc27ccbecaaafe30ca5c300d3ab4349`. The unreleased discovery migration now follows the Threat Modeller migrations as `0111_data_discovery`.

## Local checks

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

The first cold run detected an attempt to update the public suffix list. The email recogniser now uses the snapshot in tldextract 5.4.0 with networking and disk caching disabled. Include suffix updates in detector requalification. The [local image record](local-image.json) contains the OCI index, Linux image manifest and config hashes, build and test input checksums, template hashes, Python distribution versions and Debian package versions. These identifiers cover the local build only. The pilot uses `uk-english-pilot-v1` and `utf8-ordinal-v1`.

## Hardening evidence

- The controller rejected unobserved workers, another task ARN and the wrong image digest. The signed route rejected a revoked operator. A test with two tenants used real foreign runs and findings and checked both the wrong parent and exact foreign URL. AWS responses were simulated.
- Launch timeout replay reused the original execution. Cancellation between attempts reached a terminal state. Expired leases rejected writes. The controller stopped a timed-out task before finalising partial evidence. Duplicate deliveries had to be identical. Temporary callback errors reused signed message bodies.
- Two simultaneous PostgreSQL connections competed for one remaining tenant slot across distinct bindings. One request succeeded. The other was rejected. Tests covered rolling reservations, configuration errors, disabled expiry, hold, preview, scoped deletion, recent review protection, retained unresolved findings and operational alerts.
- The Linux image was rebuilt after hardening. Its packaged detector agreed with the local interpreter on both data sets. The image smoke test uses synthetic credentials and substitutes the services. No live task identity or production role was exercised.

## Detector evidence

The [synthetic-v1 measurements](synthetic-v1.json) record 2,400 labelled inputs across six classes and four formats. Each class/format pair has 50 positive and 50 negative opportunities. A true positive requires the intended entity and starting offset. Extra results are false positives and a missing expected result is a false negative. The arrays give the point estimate followed by lower and upper Wilson 95% bounds. Each stratum recorded 50 true positives, zero extra hits and zero missed hits. The generator reuses patterns and test numbers, so its nominal intervals do not describe real-world performance. All detectors remain **experimental**.

The input size was 90,980 bytes. Detector construction took approximately 0.25 s after imports and processing took 3.74 s on the development machine. The script reports native process maximum RSS. These numbers exclude task and interpreter startup, AWS calls, callback latency, retries and network costs.

The separate [challenge-v1 results](challenge-v1.json) cover 96 manually labelled, distinct synthetic examples across the six classes and four formats. Run `uv run --locked python challenge.py` from `services/data-scanner`. Each class has eight positive examples and eight lookalikes. The evaluator checks entity and start position. Each literal is scored once. Unlike the first set, these examples are independent of its generator. They are too small for release qualification.

Email returned seven correct hits, two extra hits and one missed hit. Precision was 77.78% and recall 87.50%, below both proposed thresholds. A key followed by an equals sign was absorbed into the local part. One label expected an address after the separator and one expected no address. An offset error counts as both an extra and a miss. The other five classes returned eight correct hits each with no extras or misses. Keep the original labels frozen and use fresh representative cases after addressing the ambiguity.

The worker lock records Presidio Analyzer 2.2.366, spaCy 3.8.11 and en_core_web_sm 3.8.0 (MIT), requests 2.34.2 and boto3 1.42.50 (Apache-2.0). The model wheel SHA-256 is `1932429db727d4bff3deed6b34cfc05df17794f4a52eeb26cf8928f7c1a0fb85`. Preserve the installed licences and notices. Repeat the package inventory and complete licence and vulnerability reviews on the release image.

## Open gates

1. Rebuild the release UI and scanner from a reviewed commit on the target toolchain. Record the signed registry digest, package inventory, template revision, account and source region. The local builds used an uncommitted worktree and synthetic data.
2. In an authorised isolated account, test missing and wrong external IDs, role revocation, neighbouring prefix denial, pinned versions, denied KMS keys, DNS, network egress, TLS callbacks, masking and regional routing. Validate real scheduler occurrences, Fargate task identity, digest, timeouts and stop reconciliation. The callback uses per-binding signing keys and an attempt UUID. The independent ECS observation has only been exercised with simulated clients.
3. Exercise interruption before and after individual commits, API outages, expired leases, inventory removal, repeated schedules and concurrent tenants under load. The pilot retries pre-claim launch failure once. Long-lived resume from an interrupted source cursor, automatic backfill of late events and tenant-wide fair scheduling are outstanding. Per-source limits and rolling tenant reservations apply today.
4. Validate precision and recall on independent examples, with representative negative opportunities and enough diversity per class. The proposed 95% precision and 90% recall gates remain open. Contextual names, phone numbers, NHS and driving licence identifiers, secrets, archives, documents and OCR are outside the current detector bundle.
5. Establish measured source load, actual and billable usage, alarm thresholds, retention and removal verification, incident owners and a pilot budget. The operator commands support status reporting and explicit expiry batches. Scheduled cleanup, production dashboards, alert routing and price estimates remain open.
6. Verify signed-in onboarding through a completed cloud scan, user and role revocation, tenant offboarding and protected report access. Only the latest displayed history is exported. Older events remain subject to the operator retention policy. The initial adapter reads available Hunter posture snapshots. Macie and CloudWatch protection report ingestion, customer-account execution, additional source types and continuous pipelines remain future integrations.
