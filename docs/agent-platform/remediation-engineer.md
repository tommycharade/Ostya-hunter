# Remediation Engineer

The initial worker proposes one JSON CloudFormation change for a failed Prowler S3 public-access finding on a bucket with confirmed private access intent. It binds the assessment to a saved design revision, Prowler finding and snapshot, repository commit, template path and physical bucket ARN. The source binding comes from the trusted controller side.

The editor enables the four S3 Block Public Access flags on the mapped bucket. The proposal includes a unified diff, its rationale, source and candidate hashes, the verification profile and the Prowler check to repeat after an approved deployment. A public website, an unresolved bucket mapping or a public policy principal needs a maintainer decision.

## Validate a proposal

Build the worker from the repository root.

```sh
docker build -t ostya-remediation-worker:pilot -f workers/remediation/Dockerfile .
```

The editor accepts a frozen scope and the exact source bytes. The scope includes the finding, snapshot and revision UUIDs, failing check ID and state, resource ARN, repository, full Git commit, JSON template path, source SHA-256, logical ID and access intent. Invoke the editor with `propose --scope /input/scope.json --source /input/source.json --out /output/candidate`. Mount both inputs read-only and give the container a job-owned output directory. The editor writes `candidate.json`, `proposal.patch` and a proposal manifest.

Start a separate validator with the original inputs. Mount the candidate artifacts read-only and invoke `verify --scope /input/scope.json --source /input/source.json --candidate /candidate/candidate.json --patch /candidate/proposal.patch`. It constructs the expected change from the trusted source, verifies that unrelated source bytes and policies are unchanged, and records source, candidate and patch hashes together. A result is eligible for review after that check succeeds.

Run these tasks without network access for the bounded editor profile. Treat repository text as data. Use separate permissions for source ingestion, editing, validation and any later GitHub publication. Authorise a repository change against the exact verified patch digest and current Git head.

## EC2 evidence

On 12 December 2026, an authenticated request opened a Prowler finding cited by the released Threat Modeller review for the synthetic order-fulfilment revision. The proof mapped the cited bucket to a local synthetic Git commit and captured the source hash. The patch applied cleanly with Git and preserved the fixture's private reader policy. The editor and validator ran in separate, read-only containers without network access. Nine unit tests and Ruff checks passed.

Amazon CloudFormation accepted the exact candidate bytes via `ValidateTemplate` in London. That service check and the task's deterministic policy checks cover the synthetic candidate. The broader cfn-lint and CloudFormation Guard profiles are separate from this bounded pilot.

## Hosted preview

Agents opens the Remediation Engineer from its card or an explicit mention. The scope comes from an operator-provided source binding and a visible saved Threat Modeller review, including the exact finding, snapshot, revision and Git source SHA-256. Users can generate or cancel a proposal, inspect the saved Prowler finding and review, and download the verified patch and JSON record.

The existing tenant-scoped AgentJob API and Celery Beat manage dispatch and reconcile the editor and validator by agent key. Fargate uses two pinned task definitions and versioned, KMS-encrypted S3 artifacts. The tasks have read-only root filesystems and receive short-lived grants for exact input versions and attempt outputs. The EC2 controller owns the scoped role. The worker's only result is a reviewed source patch. [Fargate security considerations](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-security-considerations.html)

The London p1 pilot uses the existing synthetic order-fulfilment finding. A browser-submitted job completed on separate ECS editor and validator tasks, and its downloaded patch matched the immutable verification record. The hosted validator rejected an altered candidate. API tests covered idempotency, tenant isolation, cancellation and rejection of apply and publish requests. Desktop and mobile checks covered the drawer, keyboard navigation and original Prowler finding.

The later hosted checks covered a branch move during validation, an ambiguous bucket mapping, and controller recovery after a restart and an artifact read failure. The browser displayed separate messages for stale commits and duplicate mappings. On the isolated private S3 fixture, the bucket-level public access block check moved from FAIL to PASS while the authorized reader retained access.

For other pilots, supply the task definition ARNs, image digest, cluster, subnet, security group, artifact bucket and controller role via the OSTYA_REMEDIATION environment settings. Mount the approved binding read-only using OSTYA_REMEDIATION_SCOPE_FILE and enable it with OSTYA_REMEDIATION_ENABLED. The scope file carries the tenant, design, review, frozen scope, exact source bytes and an operator-approved top-level `source_ref` such as `refs/heads/main`. The controller checks the authoritative ref at admission, before dispatch and before saving a verified report. If the branch advances, approve a new source snapshot. Existing saved reports remain available as historical proposals.

The default source is the registered GitHub repository over HTTPS. For a synthetic pilot whose authoritative repository is on the host, mount that Git directory read-only and set `OSTYA_REMEDIATION_GIT_DIRECTORY` to its absolute path inside the controller container. The editor and validator use the frozen source and scope, with matching logic that requires a unique logical resource for the named S3 bucket.

Additional editing profiles have a separate rollout and share the same validation contract. [Reviewed OpenHands SDK source](https://github.com/OpenHands/software-agent-sdk/tree/d88f1c40cfcbfdfacaeab050dfc9ab19f36c2b3a)
