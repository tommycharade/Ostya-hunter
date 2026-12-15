# Realtime readiness for AWS

13 December 2026 · EC2 · Monitor only

**Historical pilot result on 13 December 2026 · Degraded.** All 615 operation and region pairs passed isolated qualification. The read-only check found no current Ostya pilot rules in the 17 enabled regions. No regional queue or global route received live delivery credit. Keep customer delivery blocked. MT-012 live acceptance was pending at the time of this check. For current readiness use the authenticated coverage panel and the [regional recovery procedure](realtime-coverage.md#recover-a-regional-gap).

## How to read the coverage panel

| Indicator | What it verifies | What can block delivery |
| --- | --- | --- |
| Live delivery | Current inventory, route inspection and a matched queue event from each regional reader | Stale inventory, missing or changed feed, late probe, unverified trail, unresolved history or rescan gap |
| Release qualification | The installed Realtime implementation handled every expected operation in its required locations during isolated tests | Missing, malformed, incomplete or obsolete release record, new location, unsupported or expired classification |
| Global services | Each registered global service has the required regional routes, classifications and policy approvals | Failure of a shared route, an unclassified global event or missing approval |

All three checks apply together. A quiet account can qualify without generating every registered API call. Delivery still requires monitor entitlement, an eligible rule, current permissions and an authorised recipient. Real findings, muted evidence and unresolved reads keep their own history. A successful readiness check does not resolve findings or authorise remediation.

### Live delivery

The collector reuses the normal regional reader session. It verifies the role and bound rule, target and queue before recording a digest of the STS request ID and assumed role ARN. The connection, inventory revision, policy and operation register define which evidence applies. Each region keeps at most 64 pending digests for less than 15 minutes.

A matching successful AssumeRole event must arrive on that queue. A lookup, an unrelated event or a replay cannot renew delivery. The freshness clock starts when the request was issued. Both the feed inspection and probe expire at 15 minutes. Inventory expires at 24 hours. A failed inspection invalidates the probe. Recovery needs a valid inspection, fresh delivery and reconciliation of outstanding gaps.

The five home-region groups use us-east-1. They cover IAM, Organizations, CloudFront, Route 53 and WAF for CloudFront. STS, console sign-in and S3 account controls depend on every enabled region. A shared route verifies transport for the mapped services. It does not establish that each service emitted a live event.

### Release qualification

The [qualification test](../../api/src/backend/api/tests/qualify_realtime.py) exercises queue ingestion, duplicate detection against history, classification, scoped evaluation and completion with synthetic AWS responses. It supplies scoped observations for the global control fixtures. The [release record](../../api/src/backend/api/realtime/release-qualification.json) binds the expected cases to the register, contract versions and SHA-256 hashes of the Python files in the Realtime package. Each required pair must occur exactly once. A digest detects mismatches. Protect the build and review the artifact with the code, since a digest alone does not authenticate the publisher.

The API and workers load the same file at process start or first use. Restart them together after replacing the build. Requalify after any Realtime package or catalog change. A newly enabled location outside the tested set stays blocked until covered. Customer activity cannot repair a missing release record. The owner must separately approve the three activity-only operations for the connection.

## EC2 verification

| Check | Result |
| --- | --- |
| Read-only p1 inventory | 17 enabled regions. Regional identity checks succeeded. No matching Ostya feed rules on the default buses. |
| CloudTrail | Two single-region trails visible in London. Only one showed logging, global events and a basic read/write management selector. No qualifying trail was visible in the other 16 regions. |
| Live gate | Replayed the redacted observations through the new gate with a synthetic binding and policy. 0 of 17 regional routes and 0 of 8 global groups verified. No positive live delivery or recovery claim. |
| Release qualification | 55 operations, 615 operation and region pairs including 139 global cases. 478 expected passes, 86 expected findings and 51 activity events. All matched expectations. |
| Synthetic recovery | Removed and restored each of 17 feeds independently. Every interruption blocked the account and each affected global route. Rechecked expiry, replay, wrong reader, stale scope, missing approval and invalid release evidence. |
| UI review | Rendered the coverage component with the redacted replay in isolated Chromium at 1366, 390 and 320 pixels. Keyboard focus, expansion and viewport width passed. |

The p1 check used 57 read calls for identity, inventory, rules and trail configuration. It made no configuration changes, sent no customer mail and created no AWS resources. No live tenant was enrolled. The example policy applies only to the isolated replay.

## Before a positive live pilot

1. Review [operator onboarding](realtime-coverage.md#operator-onboarding) and the proposed AWS changes. Confirm who owns the account, activity policy, test recipients and cleanup.
2. Confirm trail logging for every enabled location including global events. The monitor needs `cloudtrail:DescribeTrails`, `cloudtrail:GetTrailStatus` and `cloudtrail:GetEventSelectors` in addition to the existing inventory, history, IAM and rule reads. The collector currently accepts account-owned trails with a basic selector for all read/write management events and no excluded management sources. Advanced-only selectors and trails owned by a different account remain unverified.
3. With explicit approval, establish the regional feeds and readers, then observe real matched probes. Verify loss and recovery on a disposable feed. Do not induce destructive changes. Keep automatic remediation off.
4. Exercise the [shared customer journey](realtime-alerts-integration.md) with approved test identities and a delivery sink. Track independent customer isolation acceptance separately under MT-012.

## Reproducing the checks

Run from `api/src/backend` in an isolated test environment with disposable PostgreSQL and cache services. Use the checked-out permissions templates. Keep external email and AWS credentials out of the test environment. The explicit qualification run emits a candidate record only on success.

```bash
set -euo pipefail
output=$(mktemp -d)
python -m pytest -o addopts= --create-db -q -s api/tests/qualify_realtime.py > "$output/run.log"
python - "$output" <<'PY'
import json
import sys
from pathlib import Path
from api.realtime.qualification import EVIDENCE, validate

folder = Path(sys.argv[1])
log = (folder / "run.log").read_text()
assert log.count("QUALIFIED_RESULT ") == 1
doc = json.loads(log.split("QUALIFIED_RESULT ")[1].splitlines()[0])
assert len(validate(doc)) == 615
# Use the same key order and formatting as the project's JSON hook.
doc["results"] = doc.pop("results")
text = json.dumps(doc, indent=2, ensure_ascii=False) + "\n"
candidate = folder / EVIDENCE.name
candidate.write_text(text)
print(candidate)
assert candidate.read_bytes() == EVIDENCE.read_bytes(), "Review the changed release record"
PY
python -m pytest -o addopts= --create-db -q api/tests/test_{realtime_readiness,monitor_schema,realtime_alerts,realtime,realtime_global,alerts,alert_review,alert_milestone,rbac,agent_isolation,architecture_snapshots,billing_onboarding,cost_agent_jobs,threat_agent_jobs,remediation_agent_jobs}.py
```

Review any changed candidate against the expected register and test run before packaging. Run the regression again with the reviewed file. From `ui`, with project dependencies and Chromium installed, run the following checks.

```bash
pnpm exec vitest run --project unit --maxWorkers=1 'app/(prowler)/realtime' 'app/(prowler)/alerts' 'components/layout/app-sidebar/navigation-config.test.ts' --testTimeout=40000
pnpm exec vitest run --project integration --maxWorkers=1 'app/(prowler)/realtime' 'app/(prowler)/alerts' --testTimeout=40000
pnpm exec tsc --noEmit --pretty false --incremental
```
