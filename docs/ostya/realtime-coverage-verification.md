# Initial Milestone 2 verification, 13 December 2026

This record describes the discovery-only snapshot. See the [subsequent live pilot](realtime-coverage-live.md) for actual delivery, recovery and cleanup evidence.

**Account readiness is Degraded.** The EC2 branch `codex/realtime-coverage` starts at `eea7db24` from draft PR #33. The authenticated preview shows an inventory snapshot. There is no continuous p1 collector. The [runbook](realtime-coverage.md) covers installation and operational limits.

## What the live p1 checks establish

At 10:17:48 UTC, EC2 DescribeRegions with AllRegions and AWS Account ListRegions independently reported the same 17 enabled regions from 35 entries. The AWS session and connected provider matched. The two-region scan preference did not affect discovery.

| Region | Required operations | AWS pattern matches | Verified delivery and outcome |
| --- | ---: | ---: | ---: |
| ap-northeast-1 | 35 | 35 | 0 |
| ap-northeast-2 | 35 | 35 | 0 |
| ap-northeast-3 | 35 | 35 | 0 |
| ap-south-1 | 35 | 35 | 0 |
| ap-southeast-1 | 35 | 35 | 0 |
| ap-southeast-2 | 35 | 35 | 0 |
| ca-central-1 | 35 | 35 | 0 |
| eu-central-1 | 35 | 35 | 0 |
| eu-north-1 | 35 | 35 | 0 |
| eu-west-1 | 35 | 35 | 0 |
| eu-west-2 | 35 | 35 | 0 |
| eu-west-3 | 35 | 35 | 0 |
| sa-east-1 | 35 | 35 | 0 |
| us-east-1 | 54 | 54 | 0 |
| us-east-2 | 35 | 35 | 0 |
| us-west-1 | 35 | 35 | 0 |
| us-west-2 | 35 | 35 | 0 |
| **Total** | **614** | **614** | **0** |

AWS EventBridge TestEventPattern evaluated synthetic envelopes against the generated rule in each delivery region. All 614 registered cases matched. All 17 unregistered controls were rejected. This tests AWS pattern matching only. No test event was published. No regional feed was provisioned or deliberately interrupted. The inventory survey found no matching Ostya regional feeds.

The 24-hour history sample ended at 10:08:03 UTC. Regional management history was readable in all 17 locations. The sample covered write activity, console logins and AssumeRole, including successful attributed events for 12 operation and region pairs. The paginated sample gives a lower bound. An absent observation does not establish that no such event occurred. No history observations were converted to delivery receipts, check results or notifications.

The register includes 40 check candidates mapped to 17 existing Prowler checks, three activity classifications requiring approval and 11 unsupported operations. Across the 614 pairs, 520 require scoped checks, 51 require approved activity evidence and 43 lack support. The eight global groups have 138 required pairs. IAM contributes 13, account S3 contributes 68, sign-in contributes 17, STS contributes 34, Organizations contributes three, and CloudFront, Route 53 and global WAF contribute one each. All remain unproved end to end.

## Story evidence

| Story | Verified scope | Remaining live acceptance |
| --- | --- | --- |
| AR-201 | Account binding, independent p1 inventory, all enabled regions, explicit global locations, missing permission, simulated opt-in and disable | New-region transitions were simulated. No AWS region was enabled or disabled. |
| AR-202 | CloudFormation lint and AWS ValidateTemplate, Terraform 1.12.2 validate with AWS provider 5.100.0, equivalent event patterns, sender and reader restrictions, role replacement and queue mismatch tests | Install and tear down test stacks, validate actual trust and redrive, prove delivery isolation. |
| AR-203 | All 24 original operations plus 30 additional mappings, explicit decision and review date, regional AWS pattern tests, success, denial, multi-target and recovery fixtures | Resolve the 11 unsupported operations and obtain decisions on activity evidence. |
| AR-204 | PostgreSQL uniqueness, transaction failure and retry, duplicate transports, quarantine, scoped outcomes and two synthetic tenants | Exercise actual SQS acknowledgement and redelivery. |
| AR-205 | Bounded management history, durable cursors, pagination, stale token, throttling, data-event gaps, simulated regional fault and restoration | With approval, interrupt one disposable rule and reconcile actual overlapping deliveries. |
| AR-206 | Proof matrix, expiry, changed scope, missing service, feed loss and recovery in a reduced synthetic reference register | Supply valid current evidence for every required pair. Do not exercise destructive operations to manufacture proof. |

## Regression record

The first restricted preview write exposed a SELECT-only migration default missed by the schema-owner test database. Migration 0127 reinstalls tenant policies transactionally. The runtime startup check now requires all four tables to be isolated, writable by the tenant-scoped role and inaccessible to the identity connection. The Realtime constraint also preserves its statements when Django clones the model. The queue contract fixture was corrected to include the same policy version as both generated templates. A negative test rejects its omission.

- Frontend tests passed for 248 unit cases and 21 Chromium integration cases. Two coverage rendering tests passed again after the import formatting change. Next.js completed the production build and TypeScript validation. ESLint reported zero warnings on the changed files.
- Python checks passed for the changed modules and template generator. Regenerating both templates reproduced the same SHA-256 hashes. Django reported no migration drift.
- The restricted preview worker saved an inventory snapshot. The receipt table stayed empty. The preview database had forced row security and four tenant policies on each of the four new tables.

- The final fresh database run passed 211 tests covering Realtime, Alerts, alert review, Milestone 1, role-based access and synthetic Agent isolation. Two warnings concerned a dependency rename and Cartography's Python version support. Together with the 269 frontend cases this gives 480 passing tests, excluding reruns.
- Runtime identity checks passed with the restricted preview roles. The p1 account showed 17 regions and 614 missing proofs. Atlas and Birch each saw their own Pending provider and zero p1 regions. A rollback-only exercise used the same synthetic event ID in both organisations, delivered by history and queue, and produced one receipt and one terminal effect in each scope. Cross-tenant read, update and insert attempts were denied. The transaction rollback was verified.
- The unauthenticated API returned 401. The preview redirected signed-out visitors to sign-in for Realtime, Alerts, inbox, Agents and Data Discovery. After sign-in, the browser displayed all eight global groups and all 17 regions. London had 35 missing operations and a partial-history warning. Northern Virginia included all 54 operations. Keyboard Enter and Space expanded and collapsed the region with visible focus. Desktop, tablet and phone widths of 1440, 768, 375 and 320 pixels showed no horizontal overflow. These were Chromium viewport checks.
- The EC2 preview used a Docker copy of the API working directory. An ignore rule excluded the coverage module from the initial Git file list. The publication check explicitly included the module and compared all 14 changed API runtime files against the running preview by SHA-256. All matched. The only UI change after the production build was a blank line separating imports in a test. The test passed again. Backups were taken before both additive migrations. The existing Alerts delivery worker remains in service. No live-recovery worker was enabled for p1.

No account-wide activation, automatic remediation, replay, production change, release or push was performed. MT-012 remains pending for independent live acceptance. The Azure goal remains paused.
