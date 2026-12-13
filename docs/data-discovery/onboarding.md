# AWS inventory and source approval

This milestone covers the offline parts of DD-05 to DD-08. Approval records intent in Hunter. **An approved source stays disabled.** No production stack, AWS content permission, task, schedule or probe is created by this workflow. Live acceptance remains open for S01–S10 and MT-012.

## Customer journey

1. Connect an AWS account through **Providers** and let Hunter complete a normal inventory scan. Existing account credentials provide inventory only. The Discovery user needs metadata read and configure grants on the same role with provider and scan management. The provider group must include that account.
2. In **Data Discovery → Sources**, choose **Choose source**. Search by resource, account or region. Refresh reloads the saved inventory. It never lists S3 keys, fetches objects, filters events or starts a Hunter scan. Missing resources require an updated Hunter inventory.
3. Pick an S3 folder ending in a slash, an exact object key with a non-null version ID, or one CloudWatch log group. Optional KMS access accepts a key ARN from the selected account and region for S3. Use synthetic, non-sensitive names. The pilot supports a restricted ASCII subset of paths and version IDs.
4. Review the selection, processing account, region, retention terms and exact CloudFormation template. Check the approval box and choose **Approve scope** within 15 minutes. Changes require a new review. If a request times out, refresh Sources to check its status before proceeding.
5. The original approver can reopen the decision using **View approval** while it remains approved and their access is current. The server checks the stored decision digest and resource identity before returning the template. Other readers see the source and setup status. Selectors and trust details stay out of the normal list and export.
6. Wait for a verified platform worker and follow [AWS console setup](scheduling.md). The approver can confirm the exact stack output and then authorise a separate access check.
7. **Disconnect** requests a stop, disables further work and records a pending revocation. Follow the [verified retirement workflow](runtime-automation.md#retirement-and-evidence). The platform waits for task termination, removal of the platform worker and two independent customer reader checks. Deletion waits for that confirmation and any retention hold. After confirmation a new approval for that scope advances its revision. An old review cannot restore a revoked decision.

## Decisions and guardrails

- The pilot accepts standard AWS partition resources in London (`eu-west-2`) observed in the provider’s latest completed manual or scheduled Hunter scan within 24 hours. The resource ID, service, type and region must agree with the tenant’s scan summary. An unsupported type, malformed ARN, stale record, disconnected provider or unavailable platform account cannot be approved. A scoped inventory scan may omit resources. Missing evidence leaves those entries ineligible.
- Operators select the platform processing account centrally with `DISCOVERY_PROCESSING_ACCOUNT`. An absent or malformed 12-digit ID blocks preparation. A customer cannot submit a worker ARN, content role, external ID, platform account or actor. Keep the platform encryption and signing keys stable across API replicas and restarts. Coordinate rotation and re-approval before retiring a key.
- Preparation returns a short-lived encrypted ticket without creating a source. It binds the actor, organisation, provider, canonical resource, selection, roles, external ID, processing location, retention and revision. Approval checks the same decision again under the organisation lock and records encrypted terms, a digest and audit event. Duplicate submission returns the same source. An outstanding decision for the same scope blocks replacement. An abandoned review has no timer or access.
- Install migrations `0120_discovery_grant` and `0121_discovery_runtime` after `0119_discovery_authority` only in an approved upgrade. No existing row is activated or reclassified. Both tables require forced RLS and exclusion from the identity login. Runtime revisions deny updates to the application role. Run the existing database role checks after migrating. For application rollback, disable and drain managed work first, retain the schema and exact stop records, and keep the current offboarding tooling until retirement completes.
- An operator can attach provenance to an already disabled, drained legacy import using `discovery archive` with an explicit tenant, binding and apply flag. This operation is idempotent. It requires prior revocation confirmation where applicable. It reads no binding file and cannot register, validate or schedule the source. Older evidence stays under existing visibility controls.

## API boundary

All paths below are under `/api/v1/data-discovery`. Scope derives from the authenticated session. Setup responses use private, non-cacheable JSON:API documents. POST requests use the existing `discovery-sources` envelope.

| Method and path | Contract |
| --- | --- |
| GET `/candidates` | Provider-filtered inventory only. Accepts `filter[search]`, `page[number]` and `page[size]` up to 50. Returns a disabled reason where relevant and `meta.next`. |
| POST `/prepare` | Accepts an asset ID, mode, selector, version and optional KMS ARN. Returns the template, review terms, expiry, opaque ticket and digest. |
| POST `/approve` | Requires the returned ticket, digest and literal boolean consent. The result contains the disabled source ID and approval state. |
| GET `/{source}/approval` | Rechecks configure access, original actor, identity and decision digest. Returns the approved template and digest. |
| POST `/disconnect` | Accepts a visible source ID. Records revocation and stops admission. Repeating the request while revocation is pending is safe. |

## Cloud and runtime boundary

The API packages a copy of `infra/data-discovery/source.json` because the API image copies only its backend directory. Keep both files byte-identical. The renderer removes editable parameters and unused conditional branches. A customer review covers one specific worker principal and external ID, a fixed role name and a single account and region.

| Selection | Effective permission |
| --- | --- |
| Folder | List only with the reviewed prefix and read objects and versions beneath it. No empty prefix, leading slash, path traversal or caller wildcard. |
| Version | Read the exact object ARN under the specific version condition. No S3 list or current-version permission. |
| CloudWatch | Filter events for one log group. No unmask or mutation permission. |
| Optional S3 KMS | Decrypt on the selected regional key through S3 for the customer account. Include bucket context for S3 Bucket Keys and the scoped object context. S3 permissions still constrain object access. |

See AWS references for [S3 actions and condition keys](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazons3.html), [log permissions](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazoncloudwatchlogs.html), [S3 encryption context](https://docs.aws.amazon.com/AmazonS3/latest/userguide/UsingKMSEncryption.html) and [external IDs](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_common-scenarios_third-party.html).

For a managed stack the reviewed binding determines both role names. The optional named worker mode requires an encrypted callback route bound to the grant and runtime ID. Keep legacy stacks in their original mode. The route locates a tenant under RLS. HMAC authentication, task observation and source checks still apply. The resolver checks the latest immutable revision, expiry, resource identity, decision digest and pinned controller secret version, with no fallback to a different grant. Only the controller should receive the combined versioned secret. Worker and scheduler must retain separate purpose-specific keys.

The managed path defaults off. See the [managed runtime guide](managed-runtime.md) for signed registration and the separate customer access check. No public route writes verified runtime records. Each managed controller reconciles one tenant and binding at a time. Legacy watch mode remains file-backed. An expired or retired connection still needs stop-only recovery using the [offboarding runbook](foundation.md).

## Verification and remaining work

Use an isolated disposable EC2 database with a fresh schema. Run the Discovery, onboarding, Agent isolation and deletion tests, the production-identity isolation harness, the Discovery UI unit and Chromium suites, TypeScript, ESLint and Ruff. Compare both source template copies and run cfn-lint against the regional runtime, the base policy and each rendered variant. Inspect the phone and desktop views with synthetic names. Verify that ordinary report and export responses exclude selector and trust details.

Before live use, verify the console handoff in an approved isolated account and test automated revocation evidence and durable dispatch. Verify the signed stack, external ID, consented access check, renewal and shutdown with approved live fixtures. The approval screen does not deploy a role. A policy lint result cannot establish effective IAM access. Obtain explicit approval for billable resources or persistent access. Keep public deployment unchanged until separately authorised.
