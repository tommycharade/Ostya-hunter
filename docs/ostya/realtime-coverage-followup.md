# Realtime coverage follow-up

> **Current status** · [Updated operation register and live acceptance](realtime-register-update.md). Earlier figures on this page are historical.

**13 December 2026 · Degraded · Monitor only**

The register still requires all 614 operation and region pairs across 17 enabled regions, including 138 global service pairs. The [original pilot](realtime-coverage-live.md) produced 53 terminal results and 19 distinct proofs under the old register. The pilot feeds were then deleted. Those historical results remain intact in the [original matrix](evidence/realtime-m2/matrix.csv). The new register has a different hash and requires fresh evidence. There are **zero current delivery proofs**.

## What changed

| Category | Pilot register | New register |
| --- | ---: | ---: |
| Requires a targeted check | 520 | 556 |
| Requires approved activity evidence | 51 | 51 |
| Unsupported | 43 | 7 |
| Total required | 614 | 614 |

Register `a672934590eec39f8915f8aad9efea3d22a347aaac7babc648249f8d468ff875` changes the contracts for seven operations. The three activity classifications continue to require explicit approval. No exception, production rollout, remediation or dead-letter replay is enabled.

| Mapping | Pairs | Contract for the trusted check worker |
| --- | ---: | --- |
| EnableKey and DisableKey | 34 | Match the request and [CloudTrail response ARN](https://docs.aws.amazon.com/kms/latest/developerguide/ct-disablekey.html) to the account and region. Require [DescribeKey](https://docs.aws.amazon.com/kms/latest/APIReference/API_DescribeKey.html) metadata for that exact customer key. The Realtime control checks whether the key is enabled. A confirmed disabled key yields FAIL. A conflicting, missing or transitional state gets no credit. |
| UpdateWebACL | 1 | Only CloudFront scope in Northern Virginia qualifies. Match the [GetWebACL](https://docs.aws.amazon.com/waf/latest/APIReference/API_GetWebACL.html) name, ID and global ARN. Require a result consistent with the scoped Prowler `wafv2_webacl_with_rules` check. |
| PutRolePolicy | 1 | Bind both role and inline policy names to the account. Require the [GetRolePolicy](https://docs.aws.amazon.com/IAM/latest/APIReference/API_GetRolePolicy.html) document and the trusted reader's account. Recheck the result with the Prowler administrative access predicate used by `iam_inline_policy_no_administrative_privileges`. |

The worker must supply the current observation when completing these checks. Only the result, version, time and matching targets are recorded. The KMS control is specific to Realtime. Standard Prowler scans are unchanged. A FAIL proves execution and needs review. A declaration of PASS or FAIL without the matching observation is rejected. Continuous scheduling and alert dispatch remain outside Milestone 2.

## Read-only p1 verification

Development, isolated database tests and evaluation of redacted samples ran on EC2. The EC2 instance role matched the pilot account but could not call DescribeRegions, LookupEvents or TestEventPattern. The authorised p1 connection performed these reads after checking account identity. No credentials were copied to EC2.

- Two independent AWS inventories agreed on all 17 enabled regions. EventBridge matched **36/36** synthetic cases for the four newly mapped operations. It rejected **17/17** unregistered controls. These calls used TestEventPattern without publishing events.
- The 24 hours ending 13 December at 11:00 UTC contained no ConsoleLogin across all 17 regions. The seven days ending at the same time had no EnableKey or DisableKey events in those regions and no UpdateWebACL in Northern Virginia.
- Two customer-managed KMS state samples and two global WAF rule-count samples passed the EC2 evidence tests with replacement identifiers. The WAF checks ran against isolated projections. The tests do not establish live event attribution.
- The Northern Virginia sample from 10:34 to 10:49 UTC contained 24 successful PutRolePolicy records with both required names. The policy result tests used synthetic documents. No customer policy documents were exported.
- From 10:35 to 10:49 UTC, 51 Northern Virginia AssumeRole history entries matched the expected account and region. No retained correlation establishes the origin of the three quarantined queue messages. The earlier incident remains unresolved.
- Future quarantine records retain bounded reason codes for scope and schema failures. Overlapping failures preserve the full interval requiring a rescan. Activity credit requires positive session or sign-in evidence and an explicit list of known activity names.

## Regression results

All 244 tests in the final EC2 backend run passed, including 59 Realtime cases plus Alerts, alert review, Milestone 1, role access and synthetic agent isolation. The clean export used PostgreSQL and an isolated cache. Two dependency deprecation warnings remain. Ruff passed, and the CloudFormation and Terraform definitions regenerated byte for byte. There were no UI changes or new browser runs in this follow-up.

## Remaining work and approvals

1. Decide whether successful, attributed AssumeRole, GetFederationToken and ConsoleLogin receipts may qualify as activity only for this pilot. A genuine, fresh queue receipt is still required for each location. Historical activity cannot qualify.
2. A new all-region temporary installation, with isolated fixtures, temporary readers and cleanup, requires approval. Recheck the corrected startup ordering, regional isolation, duplicate suppression and recovery. Capture the limited diagnostics if a mismatch recurs.
3. Observe authorised activity for keys, global ACLs, federation and real console access during an active pilot. Do not change customer keys or a web ACL, create credentials or perform destructive operations to fill the matrix.
4. Seven operations still need dedicated evidence. IAM CreateRole, DeleteRole and DeleteRolePolicy need lifecycle and removal checks. Organizations AttachPolicy, DetachPolicy and UpdatePolicy require the policy type and affected target set. Route 53 ChangeResourceRecordSets requires record-specific attribution. Missing resources alone cannot establish a successful check.
5. Keep MT-012 independent live acceptance pending. Synthetic tenant tests do not establish cross-customer live acceptance.
