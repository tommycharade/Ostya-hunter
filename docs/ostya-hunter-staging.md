# Hunter development and staging

Hunter integrates on `master` in `tommycharade/Ostya-hunter`. Use a short-lived topic branch for each change. A merge updates the codebase. Publishing images and deploying them are separate operator actions.

## Where to test

| Environment | Purpose | How to identify it |
| --- | --- | --- |
| Local | Develop with the [local stack](ostya-hunter-local.md) and synthetic fixtures. | Use a dedicated Compose project, data directory and runtime file. The default UI is on localhost port 3000. |
| Preview | Exercise a feature or a migration on disposable data. | Record the branch, revision, storage and expiry with its owner. Keep the preview isolated from staging queues and schedules. |
| AWS pilot | Verify approved live integrations on the existing EC2 installation. | Check the pilot's private operator record for the endpoint, tenant and installed revisions. Record any patch image separately. |
| Shared staging | Test a single release candidate across all Hunter features. | Record the approved URL, deployed commit, image digests and acceptance results together. Confirm the installation before directing testers to it. |

The EC2 pilot is the last documented shared Hunter test installation. This repository does not provision a permanent staging site on merge. Keep environment URLs, credentials and account identifiers in the private deployment record.

## Integrate a change

1. Start from the latest `origin/master`. Check `git worktree list` and `git status` for existing work. Compare the actual changes before integrating a branch whose pull request was squash-merged.
2. Add regression coverage and the relevant component changelog fragments. Run the affected suites against an isolated database. For UI changes, check the production build and the relevant browser flows.
3. Push the branch and open a pull request into `master`. Run [Ostya foundation](../.github/workflows/ostya-milestone-0.yml) on that branch with **Publish** off. Check the exact head commit, the applicable pull request jobs and the [Data Discovery scanner](../.github/workflows/ostya-data-scanner.yml) when the worker changes.
4. Review and merge the tested revision. Verify the push checks for the resulting `master` commit. A new head requires a fresh check of the candidate.

## Prepare one release

1. When approved to publish, run **Ostya foundation** from `master` with **Publish** on. Match the revision in `ostya-release.json` to the selected merge. Keep the previous manifest for rollback.
2. The manifest pins the API, UI and MCP images. Use the API image for migrations, workers and the scheduler. Record the collector's API image separately and verify that it matches. Record any separately packaged scanner or agent worker digests and their source revisions. The foundation manifest does not include those workers.
3. Confirm the target and take a recovery point before upgrading. Review schema compatibility and the [release and rollback procedure](ostya-hunter-local.md#release-and-roll-back). Use the selected image digests without rebuilding on the host.
4. Keep one scheduler and one owner for each live feed. Avoid running parallel consumers against the same queue during a transition. Keep monitoring read-only and customer notifications disabled. Preserve existing tenant boundaries, access policies and historical results.
5. Record each running service's revision, migrations, test time, results and rollback reference. Keep the pilot and preview data separate. Retire a preview only after its owner has checked for unique work and approved its removal.

## Accept the candidate

| Area | Evidence to keep |
| --- | --- |
| Access and agents | Sign in, test two isolated tenants and verify that unavailable agent sources stay hidden. Check the expected worker versions. |
| Workloads | Follow the [pilot procedure](ostya-hunter-pilot.md). Reconcile findings with the same scan. Check the ELK inspector, shared resources, historical views and restricted access. |
| Data Discovery | Check AWS sources and a [read-only Supabase scan](data-discovery/supabase.md) of approved fictional data. Compare coverage and category counts in Discovery and the diagram. Revoke access and check both current and historical views. |
| Realtime and Alerts | Review [delivery readiness](ostya/realtime-readiness.md) and [alert routing](ostya/realtime-alerts-integration.md). Verify fresh queue receipts in every enabled region and coverage for the global services. A rescan can resolve a gap but cannot prove delivery. Test inbox routing in isolation and confirm zero external notifications. |
| Operations | Check health, pending migrations, scheduled job errors and rollback compatibility. Record unresolved failures, their impact and an owner. |

If a check fails, hold promotion. Restore the last compatible release as a set if rollback is necessary. Review database recovery before reverting across an incompatible migration.

### Supabase acceptance example

The [desktop diagram](ostya/screenshots/supabase/desktop.png), [mobile inspector](ostya/screenshots/supabase/mobile.png) and [tablet source view](ostya/screenshots/supabase/tablet.png) show the same fictional orders in a local test. Four of 18 notes matched. Three contained an email address and two contained a UK postcode. One note contained both, so the five occurrences represent four rows. Use the same distinction when comparing a workload with its source.
