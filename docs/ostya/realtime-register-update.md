# AWS Realtime coverage and acceptance

> **Historical pilot** · The [revised readiness model](realtime-readiness.md) supersedes the live per-operation gate described below. Live acceptance remains pending.

[Milestone 2](alerts-realtime-backlog.md#milestone-2--prove-aws-coverage) separates the implementation of the register from proof that the service receives and checks every operation. Neither the operator nor Alerts can mark a partially covered account ready.

## Pilot evidence

The second disposable p1 pilot ran the follow-up register on EC2. It recorded one passing scoped outcome for each of 88 changes. The Paris rule interruption left one history-only event. SQS delivered all 87 other requests. All 17 regions produced matching activity evidence for AssumeRole. Seven global diagnostic groups reached the separate queue. No sign-in or federation was staged. The account remained Degraded. All 18 stacks and the other fixtures were removed.

[Redacted verification and cleanup](evidence/realtime-m2-retest/Realtime-retest.md) · [Historical 614-row matrix](evidence/realtime-m2-retest/Realtime-retest-matrix.csv)

## Engineering follow-up

The [current register](evidence/realtime-m2-retest/register.csv) includes IAM CreatePolicy in addition to the previous 54 operations. There are now 564 targeted checks and 51 activity combinations across 17 regions, including 139 global combinations. All seven previously unsupported operations have target and evidence contracts. No prior delivery is credited to this revision. There are no running pilot feeds.

- IAM CreateRole verifies the created identity and checks the trust policy for a wildcard principal. CreatePolicy requires the matching version and administrative-access predicate. Role and inline-policy deletions require previous identity evidence and confirmation of removal. A missing object alone cannot pass.
- Organizations attachment checks require the policy identity, type and a complete, bounded list of affected targets. UpdatePolicy verifies the fingerprints of the requested changes. A partial page set cannot pass.
- Route 53 requires the zone, record name, type, routing identifier, change ID, propagation and expected presence for each affected record. The check verifies membership, not record contents.
- An attributed external STS session receives no activity credit. A matching global endpoint envelope is retained as transport evidence only. Unknown region mismatches remain quarantined. Rescans require complete results for the exact account, epoch, region, versions and unresolved interval. A rescan cannot create historical delivery proof.
- Activity approval remains restricted to the pilot. Approval alone does not supply evidence.

## Verification

The EC2 PostgreSQL regression suite passed 264 tests including Realtime, Alerts, RBAC and synthetic agent isolation. Two dependency deprecation warnings remain. The JSON feed templates match the register. CloudFormation passed cfn-lint and AWS ValidateTemplate. Terraform validation passed without applying changes. Live acceptance still requires fresh same-register evidence for the 615 combinations. MT-012 remains independent and pending.
