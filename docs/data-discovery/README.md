# Data Discovery pilot

**Local implementation for review. AWS activation is pending.** See [verification and release gaps](verification.md) before enabling a source. The worker inspects selected content in a platform account. Neither the inventory provider nor an architecture scan grants permission to read that content.

Read the [access, coverage and offboarding guide](foundation.md) before upgrading. Discovery is disabled until an organisation administrator grants selected roles access.

For Supabase Postgres, follow the [read-only table scanner guide](supabase.md). The scanner uses an operator-approved database connection and can attach tables to Vercel projects or AWS resources.

Start new AWS connections with the [inventory and approval workflow](onboarding.md). For managed sources, see the [signed runtime and access check](managed-runtime.md) and [AWS console setup and scheduling](scheduling.md). Operators can review [runtime creation and verified retirement](runtime-automation.md). The earlier binding file is for existing pilot sources only.

Use the [custom detector guide](custom-detectors.md) to test and publish organisation-specific rules and pin versions to scans and schedules.

Use the [testing strategy](testing-strategy.md) and [traceability matrix](test-matrix.md) to plan engineering review and pilot acceptance.

## How the pieces fit

Hunter uses the Prowler fork recorded in `ostya-upstream.json` (scanner 5.55.0), Django 5.2, PostgreSQL row-level security and the Next.js App Router. The new entry is under Security → Data Discovery at `/data-discovery`. Existing navigation, login, role permissions, provider visibility and server actions are reused. No sample results enter the live page.

| Component | Contract |
| --- | --- |
| `api/discovery_models.py` and migration `0111_data_discovery` | Seven tenant tables. A connection selects one Resource. Immutable policy revisions freeze the approved scope and detector, parser, sampling and budget choices. A run has execution attempts, units with observation arrays, grouped findings and append-only events for audit, assignment, review and verification. |
| `data_discovery/inventory.py`, `onboarding.py` and `registry.py` | The picker uses existing Hunter metadata. The server validates each decision and records encrypted terms under tenant isolation. Approved sources remain disabled pending separate runtime verification. |
| `data_discovery/bindings.py` | Resolves an operator-issued connection reference and verifies the account, partition, resource UUID, service, ARN and region. A keyed fingerprint binds the restricted prefix or version and authority to the registration. |
| `data_discovery/service.py` | Uses exact Resource and ResourceFindingMapping records. The exposure adapter looks only at the latest S3 public access check, with a 24-hour freshness limit. A passing public access check says nothing about other controls. Owner and application come from resource tags. |
| Architecture evidence | Matches an unambiguous native ID, account, service and region in the latest provider snapshot. Keeps snapshot digest and scan ID. Records an observed design node only when its saved source payload and baseline digest match. Does not infer movement along an edge. Missing matches remain explicit. |
| `data_discovery/controller.py` | Drives the one-shard pilot from the database. One active job per source. The execution name, lease and attempt UUID are persisted before launch. A controller restart reconciles the existing execution. |
| `services/data-scanner` | Python 3.12 worker, local model, signed callback and read-only AWS SDK adapters. Input bytes, keys and matched substrings stay out of ordinary result payloads. |
| `infra/data-discovery` | Regional ECR repository, one isolated runtime per approved binding and a separate customer read role. CloudFormation is the infrastructure source of truth. |

## Existing operator pilot only

The following describes the prior file-backed pilot. It does not provision managed onboarding. Keep prior stack templates and bindings with the releases that created them. The current customer template uses different inputs. Follow the [approval workflow](onboarding.md) for new work.

1. Select an isolated source with a matching AWS inventory entry in Hunter. Confirm that its owner accepts transient processing in the platform account and source region. Agree metadata retention, allowed export recipients and a non-sensitive display label. Use synthetic content first.
2. Apply the Django migration through the normal privileged migration process. The runtime uses the restricted application role. Keep `DISCOVERY_BINDINGS_FILE` unset until a source has been approved.
3. Use the regional `images.json` stack and the Dockerfile in `services/data-scanner`. Build a single Linux amd64 image, verify the dependency and model checksums and notices, scan and sign it, then record its ECR manifest digest. Never point the worker at a mutable image tag.
4. Provision separate random signing keys for the worker and the schedule in Secrets Manager as raw strings, plus a separate random locator key on the server. Use at least 32 random bytes per key, encoded for transport. The existing private subnets and security group must allow the required regional STS, ECR, CloudWatch Logs, S3 and Secrets Manager endpoints, DNS and the HTTPS Hunter callback. No public IP is assigned. The schedule adapter also needs the HTTPS callback. Approve the network paths and restrict egress before activation.
5. Preserve the existing source role ARN, external ID, worker role, approved selector and image digest. Do not point the pilot at a new role or widen an existing selection.
6. Mount the same read-only secret file in Hunter's API and dedicated reconciliation process. Use the top-level binding UUID as the connection reference. Fill each value below from the approved inventory and deployment, never from a request body. Use canonical lowercase UUIDs. The two accounts are twelve-digit strings.

```json
{
  "<binding-uuid>": {
    "tenant": "<tenant-uuid>",
    "resource": "<resource-uuid>",
    "kind": "s3",
    "name": "<bucket-name>",
    "prefix": "approved/",
    "label": "Approved exports",
    "revision": 1,
    "region": "eu-west-2",
    "account": "<source-account>",
    "processing": "<platform-account>",
    "role": "<customer-content-role-arn>",
    "external": "<unique-external-id>",
    "customer": "ACCT",
    "machine": "<standard-workflow-arn>",
    "definition": "<task-definition-arn-with-revision>",
    "digest": "sha256:<64-hex-digits>",
    "schedule": "<scheduler-arn>",
    "cluster": "<cluster-arn>",
    "worker_key": "<worker-secret-value>",
    "schedule_key": "<schedule-secret-value>",
    "locator_key": "<independent-random-key>"
  }
}
```

For a pinned S3 version, supply the full key as `prefix` and its non-null `version`. For logs use `kind` of `logs` and the exact group name. Omit `prefix` and `version`. The optional customer pattern accepts two to ten uppercase letters followed by a hyphen and six to twelve digits. Scope or bundle changes require a new registration. Never commit real binding files or expose them in client configuration.

7. Supervise `python manage.py discovery reconcile --watch` from the API backend, or run `python manage.py discovery reconcile` periodically. The controller needs scoped StartExecution, DescribeExecution and StopExecution on the approved state machine and executions, and ListTasks, DescribeTasks and StopTask for the dedicated cluster. Grant no source read authority to this identity. Monitor the process and its sanitized errors. Removing its binding too early prevents reconciliation.
8. Enable Data Discovery for the approved roles in **Organisation access**. The current UI no longer accepts a manual reference. Existing pilot operators can register previously approved bindings with `python manage.py discovery register`. Validate access, then review scope and limits before starting the first scan. Validation may fetch a single log event or one byte of a selected object. An empty source cannot demonstrate content access. Check each preflight result separately. A single probe cannot verify access to every object or key.
9. Use Scan history to check execution and actual coverage. Use Findings to assign, investigate, accept a time-limited exception, mark a false positive or request verification. The posture action compares the latest ingested posture evidence. Run a fresh Hunter posture scan first. Content verification repeats the original full scope and log window. Sampled policies require a new full scan. Only complete, nonempty inspected scope can support a negative verification. Exceptions retain evidence and expire. There is no source edit, native service enablement or external ticket operation.

## Detector Profile Compatibility

The current worker uses `uk-english-pilot-v2` with parser `utf8-ordinal-v2`. Email recognition treats a leading unquoted assignment such as `contact=person@example.org` as a field key and value. Offsets refer to the original extracted field. This rule can shorten a genuine mailbox with an equals sign in its local part. Repeated dots and underscores in domain labels are rejected. Detector quality remains experimental. See [measured limitations](verification.md#matched-comparison).

Before changing profiles, pause schedules and drain the earlier worker. Preserve the old image, policy revisions and findings. Use a newly approved binding for the new digest and revalidate access. A new manual scan creates the current policy. Historical policies cannot start new work with an incompatible detector or parser. A v2 worker rejects incompatible scan claims before requesting source credentials. Re-enable schedules only for reviewed current policies. A previous binding requires its matching controller and worker for rollback.

## Worker checks and recovery

Run the reconciler continuously. While a workflow is running, it queries the configured cluster for a single task with the attempt UUID as its starter. It checks the task ARN, running state, task definition and scanner image digest before binding the attempt. The workload API accepts configuration claims only from the bound ARN with the binding signature. An early claim gets a retryable 503. Ten claim attempts allow 55 seconds of backoff for the 15-second reconciliation cycle. Keep the controller's cycle time well below this window. Review [ECS task lookup](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_ListTasks.html) and [task description](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DescribeTasks.html) when configuring controller permissions.

The API rechecks the initiating user's current permission on each worker message. Cancellation, revocation or lease expiry blocks further commits. The controller checks that compute has stopped before finalising the attempt. A lost launch response reuses the same execution name and input. A pre-claim failure can retry once. A failed claimed run retains accepted units with incomplete coverage. Start a new run to cover any gaps. Forged or ambiguous task metadata, missing digests, old callback keys and changed role trust need isolated AWS tests before rollout.

## Tenant controls and operations

Set the same server-side `DISCOVERY_TENANT_CONTROLS` JSON on the API and reconciliation processes. The keys are canonical tenant UUIDs. The following example shows the pilot defaults for one fictional tenant. Retention has no default expiry. Replace the example limits with approved values before activation.

```json
{
  "00000000-0000-4000-8000-000000000001": {
    "active": 2,
    "runs": 32,
    "bytes": 4294967296,
    "units": 10000,
    "seconds": 14400,
    "hold": false
  }
}
```

Each new request reserves its policy's maximum bytes, units and scan seconds for a rolling 24 hours or until completion, whichever is later. Validation reserves one unit, one byte and 120 seconds. Preflight can still deliver a log event. Failures and cancellations retain their reservations. Retries of the same request key do not spend a second reservation. A PostgreSQL transaction lock serializes admission across the tenant's sources. These limits constrain requested work. They cannot cap the AWS bill, delivery volume, task startup overhead or retry charges.

- Run `python manage.py discovery status` from the backend for one JSON line per registered binding. Use `--binding UUID` for one source. The output includes recent run states, coverage, outcome counts, recorded bytes and available worker counters. It excludes source names, keys, locators and matched content. The tenant totals repeat across bindings and must be counted once.
- Monitor the `alerts` array for failed runs, access denials, throttling, limit exhaustion, expired leases and requests stalled over five minutes. Check stderr and process exit status separately for failed lookups. Send these signals through the operator's existing monitoring system. This command does not provision dashboards or send alerts.
- Set `retention_days` to an approved integer from 2 to 36500 to enable expiry. Set `hold` to true to suspend this command's deletions. First run `python manage.py discovery retention --binding UUID` for a preview. After review, `python manage.py discovery retention --binding UUID --apply` removes up to 100 eligible terminal runs with their attempts, location records, associated expired findings and linked history. Recheck the returned counts and repeat as required.
- Active runs, evidence for unresolved findings and recently reviewed records are protected. Source registrations, policy revisions and source-only audit events remain. The hold controls this retention command only. It cannot prevent deletion through inventory removal, tenant offboarding or database administration. Separate backup retention and offboarding procedures are required.

## API and data contract

Use Hunter JSON:API at `/api/v1/data-discovery` with type `discovery-sources`. IDs below are server-issued and tested against provider visibility. The list and detail responses contain scope and an overview. The UI exports the selected account, region and asset view, including observations, coverage limitations, decisions, versions and review events. The export is restricted metadata.

| Method and relative path | Purpose |
| --- | --- |
| GET collection, GET `/{source}` | Paginated inventory sources, optional `filter[resource]`. Nested reports show up to 50 latest runs, 50 policies, 100 latest issues and 20 events per issue. |
| POST collection | Register an approved `binding` UUID. Requires provider and scan management. |
| POST `/{source}/validate` | Requires both permissions. Supply a new UUID key. Managed validation also requires a confirmed console return, the displayed runtime and confirm_probe set to true. |
| POST /{source}/handoff and /{source}/complete | Original approver with configuration rights only. Start with a key and runtime. Return with a key, sealed ticket and exact ContentRole ARN. |
| POST /{source}/schedule and /{source}/resume | Managed sources only. Include key, runtime, previous policy UUID and confirm_schedule set to true. For the first schedule use null for previous. Supply rolling scan settings and frequency 1 or 24 on save. Resume copies a paused policy into a new revision. |
| POST `/{source}/run` | Scan management. Supply `key`, `rule` (expected, clarify or prohibit), `mode` (full or sample), `units`, `bytes`, `seconds`, `hours`, optional ISO `until` and `frequency` (0 once, 1 hourly, 24 daily UTC). For managed sources this endpoint accepts only frequency 0 and preserves recurring work. Legacy sources retain their earlier replacement behaviour. The response accepts work with HTTP 202. |
| POST `/{source}/pause` | Stop future admissions. For managed sources include the displayed runtime, previous policy UUID and a new key. Requires provider and scan management. |
| POST `/{source}/runs/{run}/cancel` | Set cancellation requested. Reconcile outstanding tasks before reporting cancellation. |
| GET `/{source}/runs/{run}/units` | Scan managers only. Paginated opaque locations, field paths, outcomes and occurrence scores. |
| POST `/{source}/findings/{issue}/review` | Account management. Action and reason required. ASSIGN takes a team or owner. FALSE_POSITIVE and EXCEPTION require 1–365 days. Never paste source values into free text. |
| POST `/{source}/findings/{issue}/verify` or `/posture` | Scan management. Verify takes a new UUID key. Posture does not change content status. |
| POST `/api/v1/internal/data-discovery/{binding}` | Dedicated HTTPS workload callback. Signed raw JSON with a 90-second clock tolerance. Separate schedule and worker keys. The operator config selects the tenant. An active attempt must match source, run, task and lease. |

Each occurrence maps to an opaque HMAC location and object version or log event identity. Field paths use ordinal indices. CSV data rows begin at one and columns at zero. JSON starts at record zero and follows zero-based array or object member positions in document order. JSON Lines starts at line zero. Offsets are Unicode character positions in the extracted field. No snippets are retained. An authorised operator with a local key list can recompute `scanner.scan.ref(bucket,key)` or `ref(group,stream,eventId)` using that connection's locator key. There is no plaintext key lookup in the browser.

## Coverage and operations

- A scan handles up to 1,000 selected units, 1 GiB of input to inspection and 120–1,200 seconds, with a 2 MiB per-unit ceiling. Batch duration stays within a single assumed-role session. An individual SDK call or parse can finish after a budget boundary. The workflow has an independent timeout. Log pages may deliver more bytes than are inspected. The manifest records delivered log bytes separately.
- S3 enumerates current objects with conditional reads and uses version IDs where returned. The result describes rolling reads. UTF-8 text, CSV with unique headers, JSON and JSON Lines are supported. Unsupported extensions, compressed files, timeouts, changes, malformed input, truncated fields and unreadable objects create explicit gaps. Parsers limit path depth, fields, matches and processing time. Text chunks overlap by 320 characters.
- Log reads use a half-open event-time window, keep existing masking and continue past empty pages. Deduplication uses group, stream and event ID. For late ingestion choose overlapping windows or repeat the same historical window. Each run has separate counts. Do not add overlapping windows as distinct records.
- A completed run can have partial or no coverage. Unknown population size stays unknown. Sampling selects a stable approximate quarter of locations using a keyed digest. Skipped units are counted separately. The classifier never counts distinct people. Assessment depends on the saved placement rule. A result older than 24 hours needs fresh evidence.
- Each unit is committed once per attempt. A second launch is allowed only after a reconciled failure before a task has claimed its work. After a claimed task dies, preserve accepted units and initiate a fresh run. An ECS success without a matching manifest cannot complete a scan. A repeated schedule uses the ARN and scheduled occurrence time. Only one active run is admitted per source.

| Incident | Owner and response | Success condition |
| --- | --- | --- |
| Access or key revoked | Source owner pauses schedules and cancels work. Inspect identity, network, read and decrypt outcomes. Restore only approved grants. | Explicit preflight succeeds, followed by a new bounded scan. |
| Cancellation, timeout or orphan task | Platform operations checks the attempt, ECS task and execution ARN. Keep reconciliation running. Inspect actual stopped status before releasing a blocked job. | No running task remains and durable state agrees. A stopped task does not revoke issued credentials. |
| Callback or database outage | Platform operations restores TLS, clock, key and database access. Workers retry bounded submissions. Preserve committed units and compare manifest totals. | The accepted result reconciles or a failed run remains visible for a fresh scan. |
| Throttling or budget limits | Source owner narrows the approved prefix or window and reduces cadence. | A new run records measured scope within limits. Previous gaps remain. |
| Detector regression or excess alerts | Detection owner pauses schedules. Register the last reviewed image and profile under a new binding, repeat evaluation and rescan. Use scoped expiring reviews. | Prior evidence remains identifiable and quality is re-evaluated. |
| Offboarding | Tenant administrator pauses schedules, requests cancellation and waits for compute reconciliation. Revoke role trust and credentials. Disable the schedule and retire the binding. Apply agreed metadata deletion and backup handling. | No new source access or eligible jobs. Record retention disposition and deletion evidence. |

Rollback the UI, API and controller together after draining jobs. Retain evidence tables through the retention decision. Do not reverse the migration on retained evidence.
