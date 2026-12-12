# Local verification and activation gates

12 December 2026 · Initial pilot base `eb56646ca9fd9678120f3fe20771f0a60641a4bd` · worktree `codex/data-discovery`

This is an implementation review record. No AWS deployment, real customer access, native service activation, external ticket or production approval occurred.

The draft PR integrates with Hunter `9e959fb30dc27ccbecaaafe30ca5c300d3ab4349`. The unreleased discovery migration now follows the Threat Modeller migrations as `0111_data_discovery`.

## Local checks

| Check | Result and scope |
| --- | --- |
| PostgreSQL 17, Django test settings | 32 passed with two deprecation warnings across discovery, architecture snapshot and Threat Modeller job tests on the integrated base. The disposable database ran migration 0111. A restricted database role exercised same-tenant reads and writes and cross-tenant denial. Django reported no model drift. |
| Application protocol | Includes authenticated registration and role-scoped listing, manual and scheduled replay, a signed workload callback, denial of wrong keys and tenant bindings, a simulated ECS and Step Functions lifecycle, duplicate unit delivery, missing manifest, cancellation, time-bounded log verification, exceptions and exact inventory/design mapping. AWS service clients were substitutes. |
| Worker | 16 passed. Presidio ran locally. Fixtures cover CSV quotation, UTF-8, nested JSON, JSON Lines, overlapping segments, duplicate fields, malformed documents, read limits, version selection, conditional reads, cancellation, changed objects, denied reads, empty intermediate log pages, token loops, duplicate events and the time boundary. |
| UI | 62 passed in 9 focused Vitest files for the sidebar, resource drawer and discovery assessment. TypeScript and changed-file ESLint passed. |
| Browser | Local Next.js with an isolated synthetic fixture, using Chrome DevTools because Playwright MCP's profile was occupied. Inspected 1440 × 900, 768 × 1024 and 375 × 812. Checked the overview, scan form, finding details, tab navigation, focus and Escape return. Mobile controls were corrected after the first pass. Fixture removed. |
| Production UI | `pnpm run build` passed with Next.js 16.4.5, Turbopack, Node 25.2.1 and pnpm 11.25.0 on macOS. The standalone build includes the dynamic `/data-discovery` route. Node emitted a `url.parse()` deprecation warning. The release UI container uses a different Node version. |
| Signed-in browser | Ran the standalone server with a disposable PostgreSQL 17 database and local Django test settings. A signed-out request returned 307 to sign-in. Signed in with a synthetic user, opened a seeded S3 finding, loaded its locations, saved a review (200), submitted a scan (202) and requested cancellation (200). A fresh sign-in preserved the review and cancellation request. Inspected desktop and mobile views, including unknown counts and single-match labels. No scheduler, cloud task or stop reconciliation ran for this request. |
| Linux image | Built and loaded `ostya-data-scanner:discovery-local` for Linux amd64. The cold-start worker test and all 2,400 examples passed with a read-only root, user 65532, networking disabled, two CPUs and an 8 GiB memory limit. |
| Infrastructure | cfn-lint 1.51.0 exited 0 on the three templates for eu-west-2. No live service validation. |
| Formatting | Ruff on the new worker and API modules and Prettier on the changed UI. |

Reproduce with a disposable test database and repository dependencies. From `api/src/backend` run `python -m pytest -q api/tests/test_discovery.py api/tests/test_architecture_snapshots.py`. From `ui` run `pnpm run typecheck` and `pnpm test:unit data-discovery app-sidebar resource-details-sheet`. From `services/data-scanner` run `uv run --locked python -m pytest -q` and `uv run --locked python evaluate.py`. From the repository root run `cfn-lint -r eu-west-2 -t infra/data-discovery/*.json`.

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

The first cold run detected an attempt to update the public suffix list. The email recogniser now uses the snapshot in tldextract 5.4.0 with networking and disk caching disabled. Include suffix updates in detector requalification. The dependency manifest was subsequently reformatted by the commit hook with no lock change. The [local image record](local-image.json) contains the OCI index, Linux image manifest and config hashes, build and test input checksums, template hashes, Python distribution versions and Debian package versions. These identifiers cover the local build only. The pilot uses `uk-english-pilot-v1` and `utf8-ordinal-v1`.

## Detector evidence

The [synthetic-v1 measurements](synthetic-v1.json) record 2,400 labelled inputs across six classes and four formats. Each class/format pair has 50 positive and 50 negative opportunities. A true positive requires the intended entity and starting offset. Extra results are false positives and a missing expected result is a false negative. The arrays give the point estimate followed by lower and upper Wilson 95% bounds. Each stratum recorded 50 true positives, zero extra hits and zero missed hits. The generator reuses patterns and test numbers, so its nominal intervals do not describe real-world performance. All detectors remain **experimental**.

The input size was 90,980 bytes. Detector construction took approximately 0.25 s after imports and processing took 3.74 s on the development machine. The script reports native process maximum RSS. These numbers exclude task and interpreter startup, AWS calls, callback latency, retries and network costs.

The worker lock records Presidio Analyzer 2.2.366, spaCy 3.8.11 and en_core_web_sm 3.8.0 (MIT), requests 2.34.2 and boto3 1.42.50 (Apache-2.0). The model wheel SHA-256 is `1932429db727d4bff3deed6b34cfc05df17794f4a52eeb26cf8928f7c1a0fb85`. Preserve the installed licences and notices. Repeat the package inventory and complete licence and vulnerability reviews on the release image.

## Open gates

1. Rebuild the release UI and scanner from a reviewed commit on the target toolchain. Record the signed registry digest, package inventory, template revision, account and source region. The local builds used an uncommitted worktree and synthetic data.
2. In an authorised isolated account, test missing and wrong external IDs, role revocation, neighbouring prefix denial, pinned versions, denied KMS keys, DNS, network egress, TLS callbacks, masking and regional routing. Validate real scheduler occurrences, Fargate task identity, digest, timeouts and stop reconciliation. The callback uses per-binding signing keys and an attempt UUID. No independent task attestation was tested.
3. Exercise interruption before and after individual commits, API outages, expired leases, inventory removal, repeated schedules and concurrent tenants under load. The pilot retries pre-claim launch failure once. Long-lived resume from an interrupted source cursor, automatic backfill of late events and tenant-wide fair scheduling are outstanding. Source budget ceilings and one active job per binding apply today.
4. Validate precision and recall on independent examples, with representative negative opportunities and enough diversity per class. The proposed 95% precision and 90% recall gates remain open. Contextual names, phone numbers, NHS and driving licence identifiers, secrets, archives, documents and OCR are outside the current detector bundle.
5. Establish measured source load, actual and billable usage, alarm thresholds, retention and removal verification, incident owners and a pilot budget. Platform dashboards, retention automation and price estimates have not been delivered. Operational evidence is available through scan summaries and attempt records.
6. Verify signed-in onboarding through a completed cloud scan, user and role revocation, tenant offboarding and protected report access. Only the latest displayed history is exported. Older events stay in PostgreSQL. The initial adapter reads available Hunter posture snapshots. Macie and CloudWatch protection report ingestion, customer-account execution, additional source types and continuous pipelines remain future integrations.
