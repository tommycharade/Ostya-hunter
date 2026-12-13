# Realtime live delivery and recovery in p1

**13 December 2026 · EC2 · Temporary monitor-only pilot**

The controlled recovery test passed. All 88 changes had one completed scoped check and one matching CloudTrail event. The account remained **Degraded**. Evidence for 71 of 614 required operation and region combinations does not establish full-account coverage. These results describe the pilot at 11:40 UTC, before teardown. No monitoring remains active from this pilot.

## Approval and scope

The pilot allowed successful, attributed queue events for `AssumeRole`, `GetFederationToken` and `ConsoleLogin` to count as activity. They do not produce a finding or authorise a change. A matching pilot session produced live `AssumeRole` evidence in all 17 enabled regions. No federation credentials were requested and no console login was staged. A separate CloudTrail search across all 17 regions from 11:30:35 to 11:39:26 UTC found no sign-in event.

The EC2 runner used an isolated database and cache, one temporary feed in each enabled region and a separate diagnostic feed in Northern Virginia. A temporary multi-region trail delivered nonempty log objects for all 17 regions. CloudFormation completed both queue policies before starting the corresponding rule in all 18 stacks. The templates passed cfn-lint and AWS ValidateTemplate. CloudFormation Guard was unavailable.

Only temporary resources were changed. Public access blocks stayed enabled on the empty test buckets. The bucket policies denied insecure transport. The inert role rejected assumption and the identity test policies only denied permissions. No changes to existing account resources, KMS key state or web ACLs were made. No dead-letter replay or automatic remediation was performed. MT-012 live acceptance remains pending.

## Delivery and recovery

| Controlled change | Attempts | Live queue | CloudTrail history | Checks passed |
| --- | ---: | ---: | ---: | ---: |
| Set all four bucket public access blocks | 17 | 17 | 17 | 17 |
| Reapply blocks with Paris feed disabled | 17 | 16 | 17 | 17 |
| Reapply blocks after restoring Paris | 17 | 17 | 17 | 17 |
| Add and remove a bucket deny policy in each region | 34 | 34 | 34 | 34 |
| Add an inline deny policy, attach and detach a managed deny policy | 3 | 3 | 3 | 3 |
| **Total** | **88** | **87** | **88** | **88** |

The runner correlated each request to its event ID, exact target and live scoped Prowler check. CloudTrail and queue columns overlap. The Paris interruption was the only history-only result. The disabled binding was rejected twice while the other 16 bindings validated. After restoration, all 17 bindings validated and all 17 new requests arrived through SQS. An earlier connection timeout in Seoul cleared on retry.

Seven bounded recovery passes read 281 CloudTrail pages. No recovery cursor or history gap remained at the final audit. Repeated delivery and overlapping reads produced 335 duplicate attempts for the controlled changes. Each of the 88 receipts had exactly one accepted attempt and one terminal outcome. Further completion attempts were rejected.

All 17 regional dead-letter queues passed the encryption and redrive policy checks. The final check reported zero visible or in-flight messages. AWS rejected the Paris reader's request for London queue attributes. That test covers regional isolation within p1. It does not establish isolation between live organisations.

## Global services

The diagnostic feed matched real, read-only requests from seven of eight global service groups. Diagnostic traffic is excluded from the product coverage count.

| Group | Diagnostic result | Registered pilot evidence |
| --- | --- | --- |
| IAM | GetRole delivered | PutRolePolicy, AttachRolePolicy and DetachRolePolicy each passed in Northern Virginia |
| STS | GetCallerIdentity delivered | AssumeRole in 17 regions. GetFederationToken remains unobserved |
| AWS sign-in | No ConsoleLogin observed | None |
| Account-level S3 | GetAccountPublicAccessBlock delivered with NoSuchPublicAccessBlockConfiguration | None. The API error establishes transport only |
| Organizations | DescribeOrganization delivered | None |
| CloudFront | ListDistributions delivered | None |
| Route 53 | ListHostedZones delivered | None |
| WAF global | ListWebACLs delivered | None |

The register includes 138 global operation and region combinations. There were 20 proofs before applying regional feed health and 15 eligible global proofs afterward. These counts are subsets of the full register.

## Why the status remained Degraded

* **Ireland, eu-west-1** — two unrelated AssumeRole events had another target account. The collector required a scoped rescan and did not count them as p1 activity.
* **Northern Virginia, us-east-1** — two delivery attempts were quarantined for a region mismatch. The captured global STS envelope did not match the pilot session. These were excluded. Both regions still required a scoped rescan when evidence was frozen.
* **IAM** — creation of the temporary deny-only policy generated an unclassified CreatePolicy event. The account gate remained closed. This event is outside the 614 registered combinations.

Fifteen regional feeds met the health gate despite successful final binding checks across all 17. A healthy binding proves configuration. Unresolved evidence still requires investigation.

| Registered class | Required | Evidenced during pilot | Outstanding |
| --- | ---: | ---: | ---: |
| Targeted check | 556 | 54 | 502 |
| Activity only | 51 | 17 | 34 |
| Unsupported | 7 | 0 | 7 |
| **Total** | **614** | **71** | **543** |

Repeated checks of the same operation in a region count once. The seven unsupported operations are IAM CreateRole, DeleteRole and DeleteRolePolicy, Organizations AttachPolicy, DetachPolicy and UpdatePolicy, and Route 53 ChangeResourceRecordSets. They need dedicated evidence contracts. The next engineering priorities are scoped rescan recovery, explicit handling of CreatePolicy and the remaining operation contracts. Genuine sign-in or federation events would require an authorised observation window. None are credited here.

## Cleanup and reproducibility

CloudFormation confirmed DELETE_COMPLETE on all 18 stacks and all 108 stack resources. That includes 36 queues, 36 queue policies, 18 EventBridge rules and 18 reader roles. The three standalone roles, four inline policies, one managed policy, 17 empty buckets, temporary trail, 60 temporary log objects and log bucket were removed. The runner exited. Its isolated database, cache and network were removed.

A separate inventory across the 17 enabled regions found no matching pilot queues, rules or trails. Account-level checks found no remaining pilot roles, managed policies or buckets. Both pre-existing trails were still logging.

The EC2 worktree matched the saved follow-up to commit `1b3f5e71`, including its unpushed scope changes. This evidence applies to that worktree. Register SHA-256 is `a672934590eec39f8915f8aad9efea3d22a347aaac7babc648249f8d468ff875`. No code was published or deployed to the customer preview in this run.

[Operation matrix](Realtime-retest-matrix.csv) · [Controlled receipts](Realtime-retest-receipts.csv) · [Activity receipts](Realtime-retest-activity.csv) · [Run details](Realtime-retest-summary.json) · [Cleanup audit](Realtime-retest-cleanup.json)
