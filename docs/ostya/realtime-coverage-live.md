# Realtime delivery and recovery pilot

**13 December 2026 · p1 · Degraded · Live acceptance remains open**

The EC2 pilot verified all 53 controlled changes and **19 of the 614 required operation and region pairs** in register `e73db8acb8aa`. The repeated tests for one operation in a region provide one coverage proof. The account cannot go live. These are historical results for temporary feeds. The authenticated preview retains the separate discovery snapshot with no active feeds.

The [coverage matrix](evidence/realtime-m2/matrix.csv) lists every required pair and its status at the end of the pilot. The [receipt ledger](evidence/realtime-m2/receipts.csv) lists the 53 controlled changes. It contains event ID hashes, delivery paths, duplicate counts and scoped results.

## Live results

| Controlled change | Expected | Received through SQS | In CloudTrail history | Terminal Prowler results |
| --- | ---: | ---: | ---: | ---: |
| Baseline S3 public-access blocks | 17 | 17 | 17 | 17 PASS |
| S3 while the Paris pilot rule was disabled | 17 | 16 | 17 | 17 PASS |
| S3 after the Paris rule was restored | 17 | 17 | 17 | 17 PASS |
| Attach and detach a deny-only policy on an inert IAM role | 2 | 2 | 2 | 2 PASS |
| **Total** | **53** | **52** | **53** | **53 PASS** |

The two inventories agreed on all 17 enabled commercial AWS regions. The temporary multi-region trail reported all read and write management events, global services, successful log delivery and presence in every enabled region. The worker ran from the development EC2 instance using its instance identity and temporary assumed roles. A separate PostgreSQL database and cache kept pilot activity out of customer workspaces.

The pilot re-applied all four S3 block settings to empty tagged test buckets. It checked their effective bucket settings before attributing outcomes. The IAM target had a deny-only trust policy. Its temporary managed policy only denied access to a test object path. No customer policy, bucket, trail or regional opt-in was changed.

The EC2 harness called the repository's collector, receipt, recovery and completion functions. It used the original Prowler check classes with a single-resource view of the live AWS reads. The two check IDs were `s3_bucket_level_public_access_block` and `iam_role_administratoraccess_policy`. The harness supplied the scope and called the checks explicitly. The milestone does not provide continuous production check scheduling or Alerts delivery.

## Recovery and isolation

- Paris alone rejected the disabled rule. The other 16 feeds remained verifiable. The missing Paris request ID correlated with exactly one CloudTrail receipt. It never received queue credit. The restored Paris feed delivered the next test.
- The collector paged through history and overlapped recovery windows. The first attempt overlapped another inventory refresh and four regions rejected the stale run. A separate retry succeeded. The final continuation in Northern Virginia completed on restart. No cursor remained outstanding for the test interval.
- The 53 events produced 53 distinct receipt hashes and one terminal result each. There were 111 duplicate transport attempts. Repeating completion never wrote a second result.
- All 17 regional dead-letter queues were encrypted with redrive restricted to their source. The Paris reader could not read the London queue. London's identity, policy and target checks still passed after teardown began in Canada.
- The collector quarantined three additional envelopes in Northern Virginia. The limited diagnostic for two showed an account or region mismatch on AssumeRole. The first retained only the generic invalid or misrouted marker. Their origin was not established. They did not count as verified events. One regional gap remained at the final snapshot.

## Global service evidence

| Group | Evidence | Limit |
| --- | --- | --- |
| IAM | GetRole reached the diagnostic queue. AttachRolePolicy and DetachRolePolicy each reached the main queue and passed their scoped check in Northern Virginia. | 2 of 13 required pairs proved. |
| STS | The collector observed scoped AssumeRole traffic in all 17 regions. A GetCallerIdentity read reached the diagnostic queue. | No activity approval was inferred. |
| S3 account controls | GetAccountPublicAccessBlock reached the diagnostic queue. The probe verified transport only. | Account controls were left unchanged. Bucket-level results do not establish account-level coverage. |
| AWS Organizations | DescribeOrganization reached the diagnostic queue. | No organisation policy was changed. |
| CloudFront | ListDistributions reached the diagnostic queue. | No distribution was updated. |
| Route 53 | ListHostedZones reached the diagnostic queue. | No DNS record was changed. |
| WAF for CloudFront | ListWebACLs reached the diagnostic queue. | No web ACL was changed. |
| Console sign-in | All 17 regional history queries succeeded and found zero ConsoleLogin events during the sampled interval. | An authorised real console login is still required. |

The diagnostic queue was independent of the product feeds. Its seven correlated read events establish delivery for those reads only. The main register has 138 required global pairs. Two received scoped outcomes. Across regional and global scopes, 501 pairs lack an end-to-end result, 51 require explicit activity approval and evidence, and 43 involve unsupported operations.

## Feed installation fix

The original Northern Virginia dead-letter queue reported three messages. Sampling identified pilot CreateRole traffic marked NO_PERMISSIONS. The original EventBridge rule reached CREATE_COMPLETE at 10:37:36 UTC and its sender policy at 10:38:25 UTC. The ordering exposed a window in which events could arrive before SQS accepted the sender.

The CloudFormation generator now derives the exact rule ARN from the binding, partition, account and region. The rule explicitly depends on both queue policies. Terraform already orders the target after both policies. A regression test reproduced the missing dependency before the change. All 27 Realtime tests, Ruff, cfn-lint, AWS ValidateTemplate and repeat generation passed after it.

A new installation in Northern Virginia completed the queue policies at 10:44:51 and 10:46:12 UTC. The rule completed at 10:47:14 UTC. An additional S3 test produced a correlated queue receipt and a passing scoped check. The replacement dead-letter queue was empty before and after the test. This separate installation check is excluded from the 53-change cohort. The original 17-region rollout used the original ordering. The corrected deployment was exercised in one region.

## Publication checks

The EC2 publication run tested a clean export of the Git index with a fresh PostgreSQL database and an isolated cache. All 212 backend tests passed, including the 27 Realtime tests and the new installation-order regression. The two dependency warnings also appeared in the [initial run](realtime-coverage-verification.md). Both infrastructure templates regenerated byte for byte. The unchanged UI had already passed 248 unit tests, 21 Chromium integration tests and the production build. The combined count is 481, excluding reruns.

## Cleanup and next gate

Cleanup confirmed at 2026-12-13 10:52:20 UTC. All 19 CloudFormation stacks reached DELETE_COMPLETE. Independent inventories in the 17 regions found no remaining pilot rules, queues or trails. No pilot IAM roles, managed policies or S3 buckets remained. The 17 empty test buckets and 61 log objects in the private log bucket were removed. Pre-existing trails continued logging. The separate EC2 pilot database, cache, network and binding files were removed. No dead-letter message was replayed. The redacted receipt ledger, coverage matrix and cleanup record are retained as evidence.

Keep the account Degraded. Review the unmatched envelopes and the startup failures before wider installation. Obtain explicit decisions on activity classifications, implement unsupported resolvers and acquire safe, attributed proofs for the remaining operations. A destructive API call must never be made just to satisfy a coverage target. No production feed, automatic remediation or dead-letter replay was enabled. MT-012 independent live acceptance remains pending.
