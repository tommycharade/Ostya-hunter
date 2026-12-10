# Ostya-hunter product backlog

Ostya-hunter is a new GitHub repository based on the open-source Prowler Local Server. The product is branded **Ostya**. **Architect** is a built-in workspace that turns cloud scans into documented architecture and lets a user develop an editable design from a saved scan.

The customer journey is **connect a cloud account → run a scan → open Architecture → inspect evidence and findings → create an editable design**. The same account connection supplies the security scan and the architecture collectors. Prowler remains the source for scan results, provider connections and tenant access. The Architect receives a validated workload snapshot and returns a validated diagram or design revision.

The [implementation plan](ostya-hunter-implementation-plan.md) records the integration boundaries, delivery order and AWS release gate. Each story below is ready to become a GitHub issue.

## Milestones

| Milestone | What the team can demonstrate | Stories |
| --- | --- | --- |
| 0 · Branded foundation | A fresh install built from the fork signs in, connects a provider and runs the existing scan flow under the Ostya brand. | OH-001–OH-004 |
| 1 · AWS as-built architecture | A completed scan opens a workload diagram with supported request, event and failure paths, evidence, findings and sequence views. | OH-005–OH-017 |
| 2 · Editable design and pilot | A user creates a design from the saved scan, revises it against a profile and can still reproduce the original scan view after a rescan. | OH-018–OH-021 |
| 3 · Broader coverage | Users compare snapshots, add sampled runtime evidence and bring Azure workloads into the same workspace. | OH-022–OH-025 |

The first release target is the AWS pilot through milestone 2. The reference workload is order fulfilment. Its verification scope is one connected AWS account, a deployed HTTP API, intake and consumer Lambda functions, EventBridge fan-out, SQS and a dead-letter queue. Use a separate CloudFront fixture to test path-to-origin joins. Azure security scans remain part of the underlying Prowler functionality. Azure architecture coverage has its own milestone because its topology collection differs from AWS.

## Shared implementation decisions

- **One product and one tenancy model.** Build the product in the Prowler Local Server fork. Use the fork's existing provider connections, scan IDs, server-side identity and tenant role checks. Integrate the renderer into the Next.js app. Run collection in the Python worker and reuse the TypeScript architecture contracts, validators and runtime behind an internal interface. Confirm exact packaging in OH-001 and OH-014.
- **Two kinds of saved work.** An as-built view points to an immutable scan evidence snapshot. An editable design starts from a specific as-built view and records its source snapshot and revision. Its user decisions, proposed changes and selected architectural profile belong to the design revision. A rescan can produce a new as-built view while both earlier views and editable revisions retain their own source evidence, subject to the workspace's retention policy.
- **The collector establishes facts.** Treat resource metadata, tags, findings and trace content as untrusted input. Use typed provider collectors and deterministic resource joins to establish topology. The Architect can choose layout, labels and which supported journeys to highlight. The server validates every returned reference. Model input contains a bounded, redacted projection. The collector retains its own cloud credentials. Port the deployed-evidence planner from `ostya-architect/server/aws-inventory/architect.ts`.
- **Keep evidence and interpretation visible.** Distinguish configured relationships, calls observed in sampled telemetry, owner-confirmed behaviour and proposed changes. Display collection failures as coverage gaps. A configuration edge is evidence of a configured integration. A trace is evidence of activity in its recorded sample window. A security finding is a check result, with its own scan date and status.
- **Scope of the pilot.** Use an existing, authorised AWS test workload to validate scan, architecture and design flows. Start with workload selection within one provider connection. Broader inventory and multi-account application discovery can follow once the evidence contract works at that scope.

### Architecture evidence contract

The names below describe the proposed first schema. Fix the wire names and compatibility rules in OH-006 before the first worker and renderer integration.

| Record | Required information |
| --- | --- |
| Snapshot | Tenant and provider connection references, source scan ID, schema and collector versions, collection time window, selected accounts or subscriptions and Regions, coverage, completeness and content hash. Resolve tenant and provider on the server. |
| Resource | Stable provider-native ID and its account, subscription, partition or Region scope where applicable. Include type, display name, verified boundaries and attachments, and the minimum approved service facts. Never use a display label as a join key. |
| Relationship | Stable ID, source and destination, direction, relationship type, action, qualifier and evidence references. Preserve separate routes or triggers between the same endpoints. A qualifier can be a path, stage, rule, listener or alias. |
| Evidence | Source kind, collector or origin, observed timestamp, and selected fields or a protected reference. Attach scan-scoped finding IDs to resources. Record sample windows for traces and author and timestamp for owner confirmations. |
| Coverage | Scope, capability, completion state and count where available. Distinguish successful empty results, denied reads, failures, unsupported capabilities and skipped collection. |
| Saved view | Workload selection, snapshot reference and digest, canonical diagram, source resource and evidence mapping, layout version, and generation status and model metadata when applicable. |

The graph may contain explicit unresolved references from configuration. Render them as unresolved evidence, with the reference and reason if available. Only resolved, evidenced relationships enter the normal deployed-flow graph. Keep referenced external services outside the workload trust boundary unless their placement is independently established.

## Milestone 0 · Branded foundation

### OH-001 · Start the Ostya-hunter repository from Prowler Local Server

As a maintainer, I want a reproducible upstream baseline so I can build the product while continuing to receive scanner and security updates.

**Acceptance criteria**

- The new GitHub repository is named `Ostya-hunter`. It records its upstream URL, selected baseline commit, license and instructions for applying upstream updates. Record the release baseline separately from the source review commit.
- A clean checkout can build and start the fork's UI, API, scheduler, worker and service dependencies from source. Local smoke covers sign-in, provider connection setup and a fixture-backed scan whose findings appear in the UI.
- The release build identifies which fork commit and upstream baseline it contains. Preserve applicable licenses and attribution, and record modified-file notices where required.

**Technical notes**

Treat this as a new product repository. Keep the Prowler application stack and development tools, including its Python worker and the Next.js/pnpm UI. Import the reusable Ostya source with an explicit source revision and provenance for bundled provider icons. Use the current Prowler review commit as a reference when selecting the starting release. [Prowler source reviewed](https://github.com/prowler-cloud/prowler/commit/2e42daa0630de99484446f3bd437c8a4da3f7d4d) · [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0)

### OH-002 · Apply the Ostya design system to the product shell

As an operator, I want the dashboard, scan flow and Architect to feel like one product so I can move between them without relearning the interface.

**Acceptance criteria**

- The signed-in shell, navigation, authentication screens, logo, favicon and page metadata identify the product as Ostya. Once the Architect is enabled, its navigation item follows the user's access.
- Refine the scan detail screen as the representative screen. Verify its typography, spacing, theme, empty and error states, keyboard navigation and visible focus on desktop and mobile before extending the styling to inventory, findings and Architect.
- The scan and Architect flows remain usable at narrow widths and support keyboard access to navigation, dialogs and diagram inspection. Save and visually review desktop and mobile screenshots for the representative flow.

**Technical notes**

Use the existing Ostya design tokens as the visual reference and Prowler's shadcn components as the starting point. Centralise product identity and theme tokens. Preserve cloud-service icon artwork and attribution. Continue using the fork's session and authentication flow. **Depends on** OH-001. [Prowler theme](https://github.com/prowler-cloud/prowler/blob/2e42daa0630de99484446f3bd437c8a4da3f7d4d/ui/styles/globals.css) · [Prowler navigation](https://github.com/prowler-cloud/prowler/blob/2e42daa0630de99484446f3bd437c8a4da3f7d4d/ui/components/layout/app-sidebar/navigation-config.ts)

### OH-003 · Rebrand reports, onboarding and product communications

As a customer administrator, I want material issued by the product to identify Ostya so I can recognise the sender, distribute reports and find the right support channel.

**Acceptance criteria**

- Supported reports and export surfaces, including the architecture SVG, use Ostya identity. Machine-readable scan formats keep the schemas and identifiers required for interoperability.
- Invitations, alerts, connection templates and customer docs point to the configured Ostya or self-hosted origin where applicable. Verify links, sender identity and provider setup examples using synthetic recipients and fixtures.
- A release review inventories visible brand strings, external URLs, and hooks for analytics, errors and model services. Upstream links and provider marks used for attribution or documentation are identified in that review. External integrations use the fork operator's configured endpoints and credentials.

**Depends on** OH-001, OH-002. Verify the SVG branding again when OH-015 ships.

### OH-004 · Build and maintain fork-owned releases

As a release maintainer, I want the deployable product to come from this repository so a customer receives the version we tested.

**Acceptance criteria**

- Local and release manifests use fork-built artifacts for every upstream app component modified by Ostya. Verify the worker is running the same forked scan code as the API release expects.
- CI checks the Python and TypeScript changes, migration compatibility and application smoke flow. Published release artifacts record commit, upstream baseline and image digests. A deployment can select an earlier verified build under the documented migration and rollback policy.
- A documented upstream update procedure reviews scanner checks, API and dependency changes, licenses and graph schema compatibility. Keep internal imports, API routes and check IDs compatible through branding updates.

**Depends on** OH-001. Exercise the final rebrand surfaces from OH-003 before the pilot release. [Upstream Compose image defaults](https://github.com/prowler-cloud/prowler/blob/2e42daa0630de99484446f3bd437c8a4da3f7d4d/docker-compose.yml)

## Milestone 1 · AWS as-built architecture

### OH-005 · Govern access to scans, evidence and designs

As a tenant administrator, I want architecture to follow the same account access rules as the scan so users see only workloads they are authorised to inspect.

**Acceptance criteria**

- Server checks distinguish viewing an architecture, requesting generation and editing a design using the existing role framework. Viewing source resources and findings follows current provider scope.
- Cross-tenant and unauthorised provider access is denied for snapshot and design IDs, direct evidence links, exports, job status, streaming connections and retries. Direct URL access is checked independently of UI visibility.
- When provider access is removed or a connection is disconnected, the server applies the recorded retention and access policy to its evidence and derived views. Product data and model requests use server-managed credentials.

**Technical notes**

Resolve tenant and provider authorisation before enqueue and at the worker and artifact boundary. Extend the Django row-level security pattern to new records. Exercise two tenants and at least two scopes within one tenant. **Depends on** OH-001. [Prowler role checks](https://github.com/prowler-cloud/prowler/blob/2e42daa0630de99484446f3bd437c8a4da3f7d4d/api/src/backend/api/rbac/permissions.py)

### OH-006 · Define versioned evidence and coverage

As an architect, I want each resource and connection to carry evidence so I can verify the diagram and see collection gaps.

**Acceptance criteria**

- The Python producer, API and TypeScript consumer validate the same versioned contract against shared fixtures. Invalid scope, duplicate IDs, missing evidence and unresolved endpoints represented as normal edges are rejected.
- A parallel pair of routes or triggers with the same endpoints retains both edge IDs and qualifiers through serialisation and rendering. Repeating collection of the same configuration yields the same resource and relationship identity.
- Unsupported, denied, failed, skipped and successfully empty reads survive round trips. A snapshot lists its source scan, collection window and schema version.

**Technical notes**

Create a checked-in schema and make one runtime definition or generated contract authoritative. Use allowlisted fields and fixtures for AWS global and regional resources, subnets, aliases and queues. Keep semantic IDs distinct from mutable metadata and source evidence digests. **Depends on** OH-001, OH-005.

### OH-007 · Capture evidence from manual and scheduled Prowler scans

As a cloud operator, I want Architecture to use the account I connected for scanning so I can run both workflows from the same provider setup.

**Acceptance criteria**

- A manual or scheduled scan captures approved architecture fields while its provider data is available and associates them with the exact scan ID. A scoped scan records the checks, Regions and services available to architecture collection.
- Known resources without a finding can appear when their service collector enumerates them. A collector that did not run produces a coverage gap. An architecture capture failure leaves independently completed findings and reports accessible.
- A worker test runs two provider scans in one worker lifecycle and verifies that cached resource data, Region scope, redaction and credentials stay bound to the correct scan.

**Technical notes**

Use a scan-local capture interface that receives the active provider and collector outputs explicitly. Some upstream client modules instantiate their service client from a global provider. Avoid a later lookup of arbitrary loaded modules or reading the current `Resource.metadata` row to reconstruct historical scans. Keep the existing Prowler reports in their normal pipeline. **Depends on** OH-005, OH-006. [Scan entry point](https://github.com/prowler-cloud/prowler/blob/2e42daa0630de99484446f3bd437c8a4da3f7d4d/api/src/backend/tasks/jobs/scan.py#L1394) · [Example service client](https://github.com/prowler-cloud/prowler/blob/2e42daa0630de99484446f3bd437c8a4da3f7d4d/prowler/providers/aws/services/cloudfront/cloudfront_client.py)

### OH-008 · Reuse AWS graph evidence from Cartography

As a cloud architect, I want Architecture to reuse relationships already discovered in the fork so duplicate API reads are reserved for real coverage gaps.

**Acceptance criteria**

- When the AWS graph is available for the same scan, project the supported relationships using a typed allowlist. Record graph source and collection status. Attach each edge to scoped native identifiers and capture eligible placement and relationship details before that provider graph is replaced.
- The source chain resolves duplicate facts from the graph and service collectors without collapsing distinct routes. Conflicting configuration or unresolved targets are shown as evidence gaps until resolved.
- Missing, failed or delayed graph collection yields a usable partial view with an explicit status. Later graph evidence may create a new evidence snapshot for the same source scan. Views pinned to an earlier snapshot still load against that version.

**Technical notes**

Use narrow server-owned queries or a projection of the staged graph, before or as part of its publication. Keep permission relationships and inferred reachability typed separately from application requests. Collect the subset needed for architecture and preserve the graph collection timestamp, which can differ from the findings scan time. **Depends on** OH-006, OH-007. [Prowler staging and graph replacement](https://github.com/prowler-cloud/prowler/blob/2e42daa0630de99484446f3bd437c8a4da3f7d4d/api/src/backend/tasks/jobs/attack_paths/scan.py#L20)

### OH-009 · Show deployed network placement and request routing

As a cloud architect, I want a diagram to show where workloads sit and which routes actually target them so I can trace requests accurately.

**Acceptance criteria**

- The pilot can render AWS account, global, Region, VPC, Availability Zone and subnet boundaries when supported by evidence. Multi-subnet attachments use the collected subnet set. Unknown placement is visible.
- A fixture with separate CloudFront path behaviours resolves each path to its configured origin and, where supported, joins it to a deployed API Gateway stage and integration. A test covers parallel routes to the same Lambda and a missing or ambiguous target.
- When an ELB listener or registered target is supported, show the configured forwarding association. Keep certificate, DNS, security group and IAM associations as supporting configuration when available.

**Technical notes**

Use current scan fields first and port narrowly scoped Atlas reads where required. Maintain a provider capability matrix for supported origin, API and target variants. Capture the minimum route fields, such as behaviour priority, origin ID and path, deployed stage, method, integration target and qualifier. Label route and target associations as configuration evidence. **Depends on** OH-007, OH-008. See `ostya-architect/server/aws-inventory/evidence.ts` for the existing CloudFront and API Gateway join.

### OH-010 · Show event routing, retries and failure destinations

As an application owner, I want to trace how work moves through asynchronous services so I can see consumers and failure handling.

**Acceptance criteria**

- The reference workload shows its enabled EventBridge rule and distinct targets, the SQS-to-Lambda event source mapping, and the configured queue-to-dead-letter relationship. Display the redrive threshold when collected.
- Disabled mappings are identifiable as configuration. A missing target, failed read or absent evidence of a publisher remains an explicit gap. Distinguish a Lambda asynchronous failure destination from SQS redrive and from a proposed replay operation.
- A Step Functions fixture demonstrates recognised task integrations and supported choice, retry and failure branches. Unsupported or dynamic targets appear as unresolved references. Raw workflow inputs and sensitive parameters are excluded from model input.

**Technical notes**

Reuse trusted existing rule and redrive evidence where possible. Port the relevant Atlas calls for bus, rule and target enumeration, Lambda mappings, queue redrive attributes and safe state-machine projection. Retain bus identity, rule qualifiers and configured target state. **Depends on** OH-007, OH-008. [SQS relationship in the reviewed Cartography version](https://github.com/cartography-cncf/cartography/blob/0.138.1/cartography/models/aws/sqs/queue.py#L65)

### OH-011 · Publish immutable scan evidence and view revisions

As an auditor, I want a saved diagram to display the evidence from its original scan so I can reproduce it after an account changes.

**Acceptance criteria**

- Publish validated evidence as an immutable version with a content hash. A view binds to that exact version. A later scan or collection supplement creates a new version and leaves historical views linked to their original bytes.
- Duplicate deliveries and retries are idempotent. Concurrent completions cannot replace a newer preferred scan with an older one. Failed or cancelled refreshes preserve the last usable view. Partial evidence is explicitly labelled and can be inspected.
- Historical scan time, architecture collection window, result status and digest are available to authorised viewers. Retention and deletion apply through documented tenant policies to snapshot and view artifacts.

**Technical notes**

Use tenant-scoped Django records for lifecycle and references, with transactional promotion of saved artifact versions. Select appropriate existing private storage for graph payload sizes and record a verification hash. Index by tenant, connection and scan. Bind output and preferred-pointer changes to explicit state conditions. **Depends on** OH-005, OH-006, OH-007, OH-008.

### OH-012 · Choose a workload and open its architecture

As a cloud operator, I want to open Architecture from a scan or an account and choose a workload so I can focus on the system I am investigating.

**Acceptance criteria**

- Scan detail opens the specific scan. Account detail opens the newest eligible evidence and lets the user navigate to prior scans. The chosen account, Region and scan time stay visible.
- The workspace suggests workload views from explicit application tags, stack membership and verified relationships. It also supports an explicit user selection when grouping is ambiguous. Shared dependencies appear with their observed scope.
- Large inventories offer bounded workload diagrams and detail views. No evidence, partially collected evidence, empty selection and unsupported service types give specific explanations and accessible recovery actions.

**Technical notes**

Resolve the workload server-side. Keep shared network and security dependencies from merging unrelated applications into one connected component. Persist selection by stable resource IDs. **Depends on** OH-005, OH-011.

### OH-013 · Generate views asynchronously and recover from failure

As a cloud operator, I want diagram generation to run independently of the scan so I can keep using findings and retry the same evidence if the Architect is busy.

**Acceptance criteria**

- A generation job binds an authorised selection to a specific evidence hash and presents queued, running, ready, failed and cancelled outcomes. Identical generation requests are deduplicated unless the user explicitly requests regeneration.
- Failed or cancelled generation keeps the evidence and the last good view available. A retry reads the frozen input. Refreshing or reconnecting the browser resumes display of the same job and can recover its final state.
- A late result from a cancelled or superseded job cannot publish over the accepted result. Model availability has no effect on completed scan findings.

**Technical notes**

Use the fork's job mechanism for orchestration and persist state server-side. Bind write and cancel operations to the active job/version. Record the model and renderer versions when publishing. **Depends on** OH-005, OH-011, OH-012.

### OH-014 · Run the Architect on validated, redacted evidence

As a security administrator, I want the Architect to see only the facts it needs so it can explain an environment without receiving cloud credentials or changing topology.

**Acceptance criteria**

- The deployed mode receives a bounded workload projection and may choose captions, journey groups and overview selection. The validator rejects invented nodes, edges, evidence references and changes of direction or placement. An offline fixture demonstrates these rejections.
- The runtime has no cloud API or shell access. Raw tags, check prose and configuration are treated as data. Secrets, connection strings, environment values, raw policies and workflow payloads are excluded from model requests. Browser streams expose user-facing text and status.
- Hosted generation uses a pinned model route with approved-provider, no-training, retention and structured-output controls equivalent to the current hosted Ostya path. Record provider and model identifiers, request limits and output validation metadata. If an approved route is unavailable, keep the evidence available and surface a retryable generation status.

**Technical notes**

Port the TypeScript deployed-evidence planner and structured validators from `ostya-architect/server/aws-inventory/architect.ts`. Wrap them with a small internal authenticated interface. Use a mock structured model in CI. Make final packaging and the hosted model route explicit before the live pilot. **Depends on** OH-005, OH-006, OH-013.

### OH-015 · Render and export the AWS diagram in the Ostya workspace

As an architect, I want the familiar Ostya diagram with official icons, clear boundaries and directed paths so I can use it in a design discussion.

**Acceptance criteria**

- The reference workload renders a readable overview and a detail view. Primary journeys have short visible labels. Parallel edges and failure paths stay selectable and visible in the relevant view. Supporting relationships can be inspected without obscuring the primary path.
- A node opens the resource inspector. An edge shows its direction, qualifier and source evidence. A saved diagram exports as an SVG with the selected workload, scan reference, revision and Ostya branding.
- Verify desktop and mobile layout, keyboard access, visible focus, zoom and SVG export on the fork. Use fixture assertions for route count, placement, edge direction and export fidelity alongside screenshot inspection.

**Technical notes**

Port `ostya-architect/src/lib/aws-topology-renderer.ts`, the validated diagram compiler and relevant canvas, inspector and export pieces. Adapt Vite-specific asset and worker imports to the fork's Next.js build. Generate rendering inputs server-side or from validated canonical data. Keep raw model text out of diagram markup. **Depends on** OH-002, OH-009, OH-010, OH-012, OH-013, OH-014.

### OH-016 · Inspect Prowler findings in the context of a diagram

As a security analyst, I want to click a resource and see its findings so I can relate security evidence to the affected workload.

**Acceptance criteria**

- The inspector shows authorised findings from the source scan, including check title, severity, status and a link to the existing finding detail. Match by scoped native ID and preserve original finding IDs.
- Duplicate resource names across accounts or Regions never cause a match. Findings that cannot be safely matched remain discoverable through the scan's findings view. The inspector distinguishes a successful check, an assessed resource with no matching findings and a resource outside the relevant check coverage.
- Viewing an earlier architecture revision displays findings associated with that scan. Finding visibility follows the source provider's permissions.

**Technical notes**

Reuse the fork's resource and finding associations. Freeze identifiers or the required summary in the snapshot so later metadata or muting changes do not silently change the original evidence. Where links have expired under retention, display the source history that policy permits. **Depends on** OH-005, OH-007, OH-011, OH-015. [Prowler finding-to-resource mapping](https://github.com/prowler-cloud/prowler/blob/2e42daa0630de99484446f3bd437c8a4da3f7d4d/api/src/backend/api/models.py#L1302)

### OH-017 · Read sequence views from deployed configuration

As a reviewer, I want a step-by-step view of the supported request, event and failure paths so I can understand what the deployed configuration says will happen.

**Acceptance criteria**

- The reference workload shows a configured API invocation, EventBridge fan-out, queue delivery and dead-letter path. Each step resolves to known participants and a configuration evidence reference.
- A configuration sequence identifies any gaps where the next step depends on application code, a dynamic destination or missing permissions. A sequencing gap does not silently become an application call.
- Workflow choice or failure branches are represented when supported. Unsupported branches are identifiable in the sequence details. Text or layout changes keep each source step intact.

**Depends on** OH-009, OH-010, OH-014, OH-015.

## Milestone 2 · Editable design and AWS pilot

### OH-018 · Create an editable design from a saved scan

As an architect, I want to take a deployed workload into the design workspace so I can propose changes using its actual resources and placement as a starting point.

**Acceptance criteria**

- **Create design from this scan** creates a design with the selected workload, cloud scope, verified baseline facts, source snapshot ID and hash, and source view ID. Resource provenance is retained in the initial design revision.
- The user can name the design and state a goal. Material unknowns are carried into the service review notes. An editable project remains tied to the exact source after a rescan.
- Retrying the same create action returns the existing project. The as-built view stays accessible under its own permissions while edits create design revisions.

**Technical notes**

Adapt `ostya-architect/shared/architecture.ts` and its project and revision logic to tenant-owned persistence. Populate per-node service details and preserve stable graph IDs where scope and meaning match. A generated proposal records new components and paths as design decisions with their own status. **Depends on** OH-005, OH-011, OH-015.

### OH-019 · Refine and review a design in Architect chat

As an architect, I want to revise the design in conversation so I can explore changes and keep a usable record of the result.

**Acceptance criteria**

- The user can request a change, see streamed user-facing progress, and see the saved diagram update once the complete provider-specific graph and service details pass validation. Clarification is saved as conversation context.
- Existing resource IDs and unaffected facts survive a change. Historical revisions remain readable and exportable. The service inspector distinguishes baseline evidence, user-confirmed behaviour, open questions and proposed modifications.
- A user can explicitly confirm an application behaviour and record its author, timestamp and scope. The resulting design revision cites that confirmation and retains the source scan evidence for the affected resources.
- A failed validation, cancelled run or reconnect preserves the last saved revision. Simultaneous edits against the same base revision are resolved explicitly before a new revision becomes current.

**Technical notes**

Port the existing architecture request and canonical graph validators and only the controller functionality needed for design chat. Resolve saved state and tenant permissions server-side. Bind commits to the expected parent revision. Reuse the restricted model runtime with structured output and independently validated evidence references. **Depends on** OH-005, OH-014, OH-018.

### OH-020 · Apply architectural profiles to proposed designs

As a platform architect, I want each design revision to record which region and principles it used so I can check it against our standards later.

**Acceptance criteria**

- The design workspace lets the user select a provider-specific profile or explicitly opt out. Each design request resolves that choice and records the exact profile contents it used. Later profile edits affect subsequent revisions.
- A request that conflicts with a pinned region or principle is flagged for a user decision. An existing deployment with a conflict remains accurately recorded in the as-built view.
- Review status attaches to the exact saved design and profile. Configuration gaps and open decisions stay unresolved. The reviewer can trace findings to the affected resource, relationship or stated decision.

**Technical notes**

Reuse the rules and review bindings from `ostya-architect/shared/architectural-profiles.ts` and `ostya-architect/server/profile-review.ts`. Keep deterministic region and compute checks outside the model. **Depends on** OH-018, OH-019.

### OH-021 · Validate the full branded AWS pilot

As a product owner, I want a repeatable proof of the customer journey so I can decide whether Ostya-hunter is ready for its first AWS users.

**Acceptance criteria**

- In a controlled AWS test account, sign in to the fork, connect the provider, scan the known workload, open the diagram, inspect findings and evidence, and create and revise an editable design. Run this against the same commit and release images under review.
- Verify the deployed HTTP API integration, EventBridge fan-out, SQS trigger and dead-letter path against independent configuration evidence. Use a short owner-confirmed application brief to document the `PutEvents` call, HTTP 202 condition, DynamoDB conditional claim and replay approval where applicable. Check that the reference journey is readable and that each detail shows its actual source. Unconfirmed behaviour appears in review notes.
- Rescan after an authorised fixture change and verify that the current architecture reflects the change and the earlier view and design preserve their original evidence. Exercise partial permission, cancelled generation, reconnect, two-tenant access, keyboard use and mobile layout.
- Record a pass or fail for the actual pilot, required account permissions and coverage by supported relationship. Attach desktop and mobile screenshots and a sample SVG to the pilot evidence.

**Depends on** OH-001–OH-020. The source review, local fixtures and automated tests support the pilot but live-account coverage is established by this story.

## Milestone 3 · Broader coverage

### OH-022 · Compare architecture across two scans

As a cloud owner, I want to see what changed since an earlier scan so I can distinguish workload change from scan coverage change.

**Acceptance criteria**

- Compare two authorised snapshots for the same provider connection and compatible scope. Identify added or changed resources, placement and relationships by stable IDs, with evidence links on both sides.
- Mark a deletion only when the required scope was successfully collected in both snapshots. A denied, failed, skipped or unsupported read is shown as a coverage difference.
- Show the effect on the deployed view separately from changes proposed in editable designs. Both source snapshots are independently inspectable under their retention policy.

**Depends on** OH-011, OH-012, OH-015, OH-021.

### OH-023 · Add observed runtime sequences

As an application operator, I want to view sampled runtime calls alongside configured journeys so I can document dependencies discovered through telemetry.

**Acceptance criteria**

- An authorised user chooses a workload and sample window. The collector reads only the configured trace source and resolves participants to known resource IDs. It shows the time window, number of samples and unresolved spans or coverage gaps.
- Observed steps have their own timestamped evidence. Display distinct results for empty or denied reads and workloads with no trace instrumentation. Limit conclusions to calls observed in the selected sample.
- Trace bodies, user payloads and credential-bearing attributes are excluded from the saved projection and model request. An operation and two safely scoped participant references are sufficient to show a call.

**Technical notes**

Start with the existing bounded AWS X-Ray approach in `ostya-architect/server/aws-inventory/traces.ts`. Add optional permissions through the same connection. A trace view belongs to a named architecture snapshot and observation window. **Depends on** OH-005, OH-011, OH-017, OH-021.

### OH-024 · Collect Azure architecture evidence through the existing provider connection

As an Azure platform owner, I want a Prowler-connected subscription to produce architecture evidence so I can use the same workflow for Azure workloads.

**Acceptance criteria**

- An authorised Azure scan produces scoped subscription, resource group, Region and resource identities linked to its findings. A pilot workload records its VNet and subnet attachment, backend route or trigger, and private endpoint relationships when supported.
- Additional reads use the existing provider connection and explicitly report missing permissions. Resources outside the subscription or inaccessible resource groups remain scoped and visible as coverage gaps.
- Azure evidence passes the shared schema. Its identity normalisation and relationship rules have fixtures for cross-resource-group references, ambiguous endpoints and unavailable permissions.

**Technical notes**

Reuse Prowler's Azure service collectors for available fields. Evaluate Azure Resource Graph for broad inventory and use targeted Azure Resource Manager reads for relationship detail. Choose a representative Azure workload and publish its supported service map before declaring broader coverage. **Depends on** OH-005, OH-006, OH-007, OH-011, OH-021. [Azure Resource Graph overview](https://learn.microsoft.com/en-us/azure/governance/resource-graph/overview)

### OH-025 · Render and edit Azure architecture

As a cross-cloud architect, I want the same scan, inspect and edit workflow for Azure so I can review both clouds inside Ostya.

**Acceptance criteria**

- An Azure pilot scan opens a readable Azure diagram and service inspector, with official service icons and separate management and network boundaries. Azure evidence and findings link to the relevant source scan.
- The user can create and revise an editable Azure design. The Azure generation and validation contracts, Region and profile apply to the design. Saved AWS diagrams remain available through the same workspace.
- A controlled Azure test subscription verifies the selected pilot's configuration-backed relationships and the effect of partial coverage. The supported service map and production readiness status are updated from that evidence.

**Depends on** OH-015, OH-016, OH-018, OH-019, OH-020, OH-024.
