# Discovery access, coverage and offboarding

These changes cover DD-01 through DD-04 on the combined Hunter code. They do not activate an AWS runtime. Keep MT-012 and S01–S10 open. Neither the previous read-only CloudWatch import nor the local synthetic tests prove the managed path.

## Rollout and compatibility

1. Before upgrading an environment, pause existing schedules and verify that every old workflow and task has stopped. Keep the original binding available until then. Older attempts lack the references used by the new recovery operation.
2. Apply API migration `0119_discovery_authority` after the merged `0118` history. The existing tenant-protected policy row gets an independent Discovery field. No Agent permission, provider credential or historical scan enables Discovery. For safety, each pre-existing source requires a revocation check at retirement, including historical imports.
3. Coordinate the API, controller, UI and worker update. A prior API image does not enforce these grants. Do not roll back just the API while sources are enabled. Freeze access and drain work first. Preserve the migration and the stop records until cleanup is complete.
4. In **Data Discovery → Organisation access**, an account manager can enable the feature and grant metadata access to selected roles. This restores approved historical reports. It grants no AWS permissions. Independently check the role's existing provider groups.
5. New work uses parser `utf8-ordinal-v2` and the existing detector profile. The old image and benchmark files remain historical evidence. Use a separately reviewed worker digest and a new approved binding for the new worker. Revalidate and create a fresh policy. Old schedules and old finding verification cannot silently switch parsers. Historical results are unchanged.

## Permission decisions

The tenant comes from authentication. The API checks an active user, current membership, the primary role returned by Hunter's provider visibility lookup, a live policy and the explicit read grant. It checks these against the primary database. The provider must belong to that tenant, be connected and be visible to that same role. Multiple roles cannot be combined to expand visibility or assemble an action. The same principal must hold the required platform permissions on the visibility role. Background work rechecks the initiating user. An account manager can edit the grants without being able to read results.

| Grant | What it enables | Additional requirements |
| --- | --- | --- |
| Read metadata | Source reports, findings, coverage, history and resource drawer | Existing provider visibility |
| Configure sources | Review inventory and approve or disconnect scopes, validate and pause scheduling | Manage providers and manage scans |
| Run scans | Manual scan, cancellation, verification and posture check | Manage scans |
| Inspect evidence | Masked unit locations and observation details | Manage scans |
| Review findings | Assignment, review decisions and review notes | Manage account |
| Export reports | Fresh report download for the selected sources | The API rechecks access on every page |

Each grant requires read on the same role. Creating or replacing a schedule requires configuration and scan rights. A one-off scan also replaces an existing schedule, so it requires both while a schedule exists. Scheduled events and workers recheck authority. Removing read removes all dependent grants in the editor. Export control governs the supplied download operation. Anyone who can read metadata can still copy what they see.

The policy endpoints are `GET` and `POST /api/v1/data-discovery/access`. Only managers receive role assignments. Writes use JSON:API type `discovery-sources` and a full set of `enabled`, `read`, `configure`, `scan`, `evidence`, `review` and `export` attributes. Each grant contains tenant role UUIDs. Download uses `GET /api/v1/data-discovery/export` with the normal provider filters and pagination. Per-unit evidence stays on its own endpoint. Policy updates create a platform audit event.

## What an inspection establishes

A failed list request shows **Scan history unavailable**. A successful empty list shows **No scans yet**. Refresh retries the request. Missing read access has its own state.

The callback and finaliser use the same unit contract. The server checks source kind, sample selection, event time in the half-open log window, outcome, inspected bytes, field and hit constraints, persisted locators, budget, counters and manifest. The field limit includes blank fields. A successful unit counts non-blank fields towards assessment. Empty text, header-only CSV and JSON without values provide no basis for a negative result. Mixed inspectable and empty units give partial coverage. A full scan containing a sampled-out unit is invalid.

Only a completed full verification with a matching manifest, complete enumeration, assessable content and no match for the target entity can close a finding. A failed worker, incomplete enumeration, sampled inspection or inaccessible content cannot establish absence. The evidence only concerns the recorded scope and time window.

## Offboarding runbook for operators

An organisation freeze also freezes Discovery. It disables sources, removes schedules, cancels queued work and records cancellation requests for active attempts. The existing Agent quiet period and archive cleanup still apply. A separate provider retirement can use the same stop logic without freezing other providers.

Use the normal reconciler while the original approved binding is present. A missing task, an ambiguous task set or an unconfirmed workflow is a pending stop. Investigate the original execution and task under the authorised operational process. Do not delete rows or force a terminal status. Attempts now store the non-secret cluster, task definition, region and image digest in addition to the existing workflow and task IDs. No signing key or customer role is copied into this record.

For managed grants follow [runtime retirement](runtime-automation.md#retirement-and-evidence). The final confirmation command below is restricted to legacy bindings and historical imports.

The following commands are for the authorised operations team. They are not part of customer onboarding. Use the exact tenant and binding UUIDs. They are shown here for review only.

```sh
python manage.py discovery retire --tenant TENANT_UUID --binding BINDING_UUID --apply
python manage.py discovery drain --tenant TENANT_UUID --binding BINDING_UUID --apply
python manage.py discovery confirm-revoked --tenant TENANT_UUID --binding BINDING_UUID --apply
```

- **Retire** disables one source and requests stops. A previous organisation freeze already does this.
- **Drain** performs one stop-only reconciliation if the runtime file has been withdrawn. Repeat while a stop remains outstanding. It never launches work. For older attempts without references, restore the original approved configuration under change control. A completed command alone does not prove termination.
- **Confirm revoked** records an operator attestation. First independently verify removal of the customer grant, schedule and binding, or document that the historical import never had a persistent grant. All runtime processes must use the same configuration. The command rejects a configured binding or outstanding work. It cannot independently inspect customer IAM. Managed grants require separate platform and customer checks.

Provider deletion, inventory cascades and organisation purge check the relevant work, holds and pending revocations. Complete cleanup through the existing lifecycle process. Never bypass a hold. A successful purge removes the Discovery source tree and preserves the platform audit ledger until organisation deletion.

## Regression checks

Run in a disposable EC2 checkout with no live credentials and no routed AWS fixtures. Use a private PostgreSQL test database. The isolation harness creates its own disposable database and tests the production role split. The UI tests need the whole repository mounted at the parent of the UI folder for the template and URL assertions. Keep fixtures synthetic.

```sh
(cd services/data-scanner && uv run --locked pytest -q && uv run --locked python benchmark.py)
(cd api/src/backend && python -m pytest -p no:cacheprovider -o addopts= -q --tb=short api/tests/test_discovery.py api/tests/test_agent_isolation.py tasks/tests/test_deletion.py)
(cd api/src/backend && python -m pytest -p no:cacheprovider -o addopts= -q --tb=short)
API_IMAGE=LOCAL_HUNTER_API_TEST_IMAGE bash scripts/agent-isolation/database.sh
(cd ui && pnpm exec vitest run --project integration --maxWorkers=1 data-discovery)
(cd ui && pnpm exec vitest run --project unit --maxWorkers=1 --testTimeout 30000 --hookTimeout 30000)
(cd ui && pnpm exec vitest run --project integration --maxWorkers=1 --testTimeout 30000 --hookTimeout 30000)
```

The EC2 rehearsal uses the combined API and scanner dependency images with the candidate sources mounted over the application, PostgreSQL 16 Alpine and Chromium via Playwright 1.56.1. The UI root is `/repo/ui`, inside the complete repository mounted at `/repo`. The API runner is limited to 1.8 CPUs and 1,650 MiB. The browser runner has 1.6 CPUs, 4,200 MiB and 384 MiB shared memory. No app ports are published. The dependency lock is frozen and browser tests run offline. For the remaining live gates, see the [test matrix](test-matrix.md).
