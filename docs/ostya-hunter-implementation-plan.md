# Ostya-hunter implementation plan

**Project goal.** Deliver a branded fork of Prowler Local Server with Ostya Architect built in. A customer connects a cloud account, runs the existing security scan, opens an evidence-backed architecture diagram, inspects findings in context, and creates an editable design from that scan. The first release gate is one AWS order-fulfilment workload. Azure architecture follows once the AWS workflow and the evidence contract are proven.

The repository is `Ostya-hunter`. The product is **Ostya** and the design workspace is **Architect**. Use the [25-story backlog](ostya-hunter-user-stories.md) for individual GitHub issues and acceptance criteria.

## Product workflow

1. A user connects an AWS account through the fork's provider setup and starts a scan. Scheduled scans use the same evidence collection path.
2. The **Architecture** entry on scan detail opens that scan's evidence. The same entry on account detail opens the latest eligible scan and gives access to earlier scans. The user selects a workload and generates its architecture.
3. The overview shows primary journeys. The detail and sequence views show configured paths and unresolved relationships. Selecting a resource shows its placement, configuration evidence and scan findings. Selecting an arrow shows its direction, qualifier and source.
4. **Create design from this scan** opens a new editable design with the evidence version pinned. The user supplies goals, confirms application behaviour and selects an architectural profile or opts out. Subsequent design requests create validated revisions.

## Integration architecture

```mermaid
flowchart LR
    U[Ostya web app] --> A[Django API]
    A --> W[Prowler scan worker]
    W --> F[Scan findings]
    W --> E[Scan evidence projection]
    G[AWS Cartography graph] --> E
    E --> S[Saved evidence snapshot]
    S --> J[Architect job]
    A --> J
    J --> R[Restricted Architect runtime]
    R --> C[Server graph validation]
    C --> V[Validated architecture view]
    V --> A
    V -->|User creates a design| D[Editable design baseline]
    D --> A
    F --> A
```

| Boundary | Implementation |
| --- | --- |
| Prowler application | Start with the open-source Local Server. Retain its Next.js UI, Django API, tenant and provider access controls, Celery jobs and security results. Build modified app components directly from the fork and document the upstream baseline and update process. [Prowler Local Server](https://docs.prowler.com/getting-started/installation/prowler-app) |
| Scan evidence | Capture approved fields from the active provider during manual and scheduled scans. Add a projection of the same-scan AWS Cartography graph when available. Patch the provider collectors or port targeted Atlas reads for missing evidence, using the existing authenticated provider connection. [Prowler scan task](https://github.com/prowler-cloud/prowler/blob/2e42daa0630de99484446f3bd437c8a4da3f7d4d/api/src/backend/tasks/tasks.py#L513) · [Cartography staging and replacement](https://github.com/prowler-cloud/prowler/blob/2e42daa0630de99484446f3bd437c8a4da3f7d4d/api/src/backend/tasks/jobs/attack_paths/scan.py#L20) |
| Saved evidence | Keep tenant-scoped records for job state and artifact references. Store immutable evidence versions with a scan ID, scope, collection window, schema version and verified content hash. Attach a later graph supplement as a fresh evidence version. Publish preferred view pointers conditionally so older or cancelled jobs cannot displace newer results. |
| Architect runtime | Reuse Ostya's structured generation, result validation and diagram rendering. In deployed mode, provide a bounded redacted workload graph and require returned nodes and edges to resolve to that graph. Keep provider credentials in the collector. In design mode, bind the request to the saved parent revision and exact selected profile. Keep observed evidence and proposed changes visible in the same workspace. |
| Product identity | Pull the existing Ostya typography, colour and interaction tokens into the fork's component system. Apply the identity to sign-in, app shell, reports, exports, emails, docs and release images. Preserve upstream attribution and provider icon provenance. [Prowler Compose](https://github.com/prowler-cloud/prowler/blob/2e42daa0630de99484446f3bd437c8a4da3f7d4d/docker-compose.yml) · [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) |

### Data and service interfaces

- **Scan capture.** Use a scan-local interface with the resolved provider, scan ID and declared collection scope. Capture resource identity, configuration links, finding references and coverage before the provider graph or resource metadata is refreshed. Require a provider-native ID and scope for joins. Use an evidence qualifier to distinguish parallel paths, rules and stages.
- **Generation.** The app API resolves the tenant, evidence version and workload selection before starting a job. The job receives an immutable input reference and returns a validated result or a status. The UI follows that job through completion or reconnect. Explicit cancellation invalidates publication for the cancelled run. Generation retries use the same pinned evidence.
- **Inspection.** Serve read-only architecture artifacts and source finding links through the fork's authorisation. Include missing, denied, failed and incomplete collection in the view. Use the same checks on direct URLs, exports, retry, cancellation and job streams. Resolve evidence and findings against the selected scan.
- **Design authoring.** Create a design baseline from the source view and record its evidence hash. Persist proposals and owner confirmations in design revisions. Commit a change only after the graph passes validation and the expected parent revision still matches. The pilot delivers documentation and design authoring. The design workspace has no deployment action.

The backlog defines the proposed records. OH-006 settles the wire schema with fixtures accepted by both Python and TypeScript. OH-011 settles storage and retention alongside existing tenant and provider deletion rules. OH-014 settles packaging and the approved hosted model route.

### Architecture detail required for the first release

| Detail | Evidence and presentation |
| --- | --- |
| Placement and roles | Use scoped resource IDs for Region, VPC, subnet or global placement. Use the actual recorded attachments. Surface missing placement and unresolved external references. |
| Request routing | Pilot the deployed API Gateway route and integration with the correct method, stage and qualifier. Test separate CloudFront paths and origin selection in a fixture. Keep auxiliary network controls distinct from application calls. |
| Event delivery and failures | Verify distinct EventBridge targets, enabled Lambda event mappings, and SQS redrive destination and threshold where available. Display the configured sequence and the source of each step. |
| Application behaviour | Use an owner-confirmed brief for when the intake returns HTTP 202, the conditional claim in DynamoDB and the operator's replay approval. Preserve it as confirmed design context. Runtime traces are a follow-on with their own sample window and provenance. |
| Findings | Attach Prowler results by scoped native ID and selected scan. Display check status and coverage independently of the diagram. Keep existing records accessible when architecture evidence is incomplete. |

## Delivery order

| Milestone | Work and exit gate | Issues |
| --- | --- | --- |
| 0 · Branded foundation | Establish the new repository and source build. Run the existing authentication, connected provider and fixture scan paths. Prove the Ostya design system on a representative scan detail screen, then cover downstream branding and release packaging. Exit with fork-built images, a clean checkout smoke and an upstream update runbook. | OH-001–OH-004 |
| 1 · AWS as-built architecture | Land permissions and the evidence contract first. Develop scan capture and the Cartography projection alongside the canvas port using shared fixtures. Bring the source graph, stored views, job handling, resource findings and sequence views together. Exit with a fixture-backed AWS diagram, evidence links, findings, export and partial-coverage handling in the fork. | OH-005–OH-017 |
| 2 · Editable design and AWS pilot | Create the baseline-to-design flow, port chat and revision validation, then add architectural profiles. Verify the end-to-end workflow on an authorised AWS test workload using the candidate release images. Exit when the pilot evidence in OH-021 meets its acceptance criteria. | OH-018–OH-021 |
| 3 · Broader coverage | Add evidence-aware scan comparison and sampled runtime sequences. Implement an Azure collector and pilot Azure rendering and design validation using the same contract. Azure architecture gets its own live evidence and supported-service scope. | OH-022–OH-025 |

Start with OH-001. Once the fork builds, run OH-002–OH-004 alongside OH-005–OH-006. The backend and canvas teams can build against shared fixtures once the contract is agreed. The live AWS release gate depends on all issues through OH-020. The backlog lists exact prerequisites for each issue.

## Release acceptance

Use a known order-fulfilment deployment in an authorised test account. Record the fork commit, app image digests, provider scope, scan IDs, evidence schema and deployed architecture coverage. Check the following on the same build.

| Check | Evidence to retain |
| --- | --- |
| Branded scan flow | Sign-in, provider setup, completed scan and finding detail. Verify the application and worker images are fork builds. |
| Diagram fidelity | Compare the deployed route and integration, EventBridge targets, event source mapping and redrive policy against independent provider configuration. Check the directed canvas, sequence steps, inspector and SVG against the same saved graph. |
| Source provenance | Show which details came from configuration, the Prowler scan and the confirmed owner brief. Exercise incomplete coverage and an unresolved endpoint. |
| Immutability and recovery | Rescan after an authorised fixture change. Verify both scan views and the original editable baseline. Exercise retries, cancelled and late jobs, and reconnect. |
| Isolation and accessibility | Exercise separate tenants and provider scopes, including direct links and exports. Review desktop and mobile screenshots and verify keyboard focus through the scan and Architect workflows. |

Use the release runbook from OH-004 for rollback. If generation fails, keep the last validated architecture and expose its source scan time and retry state. If a release must be reverted, use compatible app and worker images and check migration compatibility before changing versions.

## Decisions to close during delivery

| Decision | When to close it |
| --- | --- |
| GitHub owner and visibility, upstream release pin and exact Ostya source revision to port | OH-001. Preserve a record of any working-tree source selected for the port as well as its base commit. |
| Artifact backend, retention, sensitive field policy and behaviour on provider disconnect | OH-005, OH-006 and OH-011. Validate access and retained history before exposing artifacts to users. |
| Packaging for the TypeScript runtime and approved hosted model route | OH-014. Set resource and output limits before live generation. |
| Authorised pilot workload, roles, test tenant and independent configuration evidence | OH-021. Confirm provisioning and validation scope with the owner of the test account. |

## GitHub handoff and source baseline

Keep this plan and the [backlog](ostya-hunter-user-stories.md) together in the new repository's documentation. Use the four milestones above and copy each `OH-` story into its own issue. Preserve the story IDs in titles and use GitHub issue links for dependencies once issue numbers exist. OH-021 is the release acceptance issue for the first AWS pilot.

The integration design uses the reviewed [Prowler commit `2e42daa`](https://github.com/prowler-cloud/prowler/commit/2e42daa0630de99484446f3bd437c8a4da3f7d4d) and its pinned [Cartography `0.138.1`](https://github.com/cartography-cncf/cartography/tree/0.138.1). The local Ostya reference was the `ostya-architect` working tree based on `776af99`, including its Atlas and diagram changes. The relevant porting references are `shared/architecture.ts`, `shared/aws-topology.ts`, `server/aws-inventory/evidence.ts`, `server/aws-inventory/architect.ts`, `src/lib/aws-topology-renderer.ts` and `tests/fixtures/aws-order-fulfilment.json` in that repository. The source review and 49 passing targeted tests establish the behaviour of the current Ostya code and fixtures. Release readiness for the combined product is assessed under OH-021.
