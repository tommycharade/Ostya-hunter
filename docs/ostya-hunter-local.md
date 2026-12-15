# Run Ostya locally

Ostya-hunter builds the Ostya application from the open-source Prowler Local Server fork. The default Compose manifest builds the UI, API and MCP server from this checkout. The API, worker and scheduler share the same API image. Its scanner imports come from this checkout and its Python dependencies use the API lockfile.

## Start a clean checkout

Use Docker with Compose and BuildKit, Git, Python 3 and OpenSSL. Allow space for the source checkout, image layers and build cache. The full container build is heavier than running the UI alone.

```sh
git clone https://github.com/tommycharade/Ostya-hunter.git
cd Ostya-hunter
scripts/ostya/stack init
scripts/ostya/stack build
scripts/ostya/stack up
```

Open [Ostya](http://localhost:3000/sign-in). Register a local user, then connect an account with your authorised scanner credentials. The default database and model settings are intended for loopback development. The API documentation is available at [localhost:8080](http://localhost:8080/api/v1/docs).

`stack init` generates per-install development secrets in `.env.ostya.local` and leaves an existing file intact. Keep it with the local data. Replacing its secrets can invalidate stored credentials and sessions. The bundled `.env` remains the base configuration. Override `AUTH_URL` and `DJANGO_UI_BASE_URL` together if the UI address changes. Set `UI_API_DOCS_URL` to the browser-accessible API reference when deploying to a different origin. Compose binds published ports to loopback.

```sh
scripts/ostya/stack ps
scripts/ostya/stack logs --tail=80 api worker worker-beat ui
scripts/ostya/stack down
```

Stop or rebuild the stack without deleting data. The default database and graph data live under `_data`. Use an explicitly different `OSTYA_DATA_DIR` and project name for a fixture stack.

## Verify a fixture scan

Use an isolated project while the normal stack is stopped so its loopback ports are free. The smoke script refuses a database that already has users. It loads the synthetic upstream fixture records, signs in through the API and configures a synthetic AWS provider and role. It runs the connection and scan jobs in the worker image with cloud calls replaced by fixture responses, then checks the saved finding and Ostya sign-in.

```sh
export COMPOSE_PROJECT_NAME=ostya-hunter-smoke
export OSTYA_DATA_DIR="$(mktemp -d)"
export OSTYA_RUNTIME_ENV_FILE="$OSTYA_DATA_DIR/runtime.env"
scripts/ostya/stack init
scripts/ostya/stack build
scripts/ostya/stack up
scripts/ostya/smoke
```

Sign in using the synthetic fixture account in the [upstream test guide](developer-guide/end2end-testing.mdx). Verify that the Milestone 0 fixture scan appears under **Scans** and its synthetic S3 finding appears under **Findings**. To automate the browser check, run `pnpm exec playwright test --config=playwright.ostya.config.ts` from `ui` after installing the UI dependencies and the Playwright Chromium browser. The fixture substitutes for cloud connectivity. Use your own approved provider connection to verify actual access. Stop the isolated stack with `scripts/ostya/stack down --volumes` when finished.

## Customer-facing identity and integrations

| Surface | Ownership |
| --- | --- |
| App, authentication, scan and findings shell, API reference, HTML scan reports and compliance PDF covers | Ostya branding in the app and report templates. Machine-readable scan formats and check IDs retain their existing contracts. |
| Support and local operator docs | The Ostya-hunter repository and the installed API reference. Provider manuals and Prowler Hub remain upstream references. |
| AWS onboarding | File downloads point to the fork's role templates. The optional AWS quick-create link uses the upstream public S3 template. Review the template and enter the account and trust parameters for your deployment. |
| Invitations and alerts | Local invitations use shareable links at the Ostya origin configured in `AUTH_URL`. Scheduled findings alerts and their confirmation emails require the upstream Prowler Cloud service. Ostya Local provides its configured reporting integrations under **Integrations**. |
| Analytics | `UI_GOOGLE_TAG_MANAGER_ENABLED` and `UI_GOOGLE_TAG_MANAGER_ID` control Google Tag Manager. `UI_POSTHOG_ENABLED`, `UI_POSTHOG_KEY` and `UI_POSTHOG_HOST` point to the operator's PostHog project. The default local install leaves these integrations off. |
| Error reporting | `DJANGO_SENTRY_DSN` configures backend error reporting. `UI_SENTRY_ENABLED` and `UI_SENTRY_DSN` configure the corresponding UI integration. The local defaults leave both destinations unset. |
| Models and OAuth | The operator configures Lighthouse model credentials and any compatible API endpoint. `PROWLER_MCP_SERVER_URL` defaults to the fork-built MCP service. Configure OAuth callback URLs for the installed origin. |
| Downloaded HTML reports | The report header and wordmark use Ostya. The interactive report loads shared libraries for Bootstrap, DataTables and Font Awesome from their existing CDNs. Links to check documentation point to Prowler Hub. |

The [Ostya backlog](ostya-hunter-user-stories.md) records the Architect release criteria. Cloud-service icons, compliance marks and references remain attributed to their publishers.

## Inspect saved architecture evidence

Open **Scans**, then choose **View Architecture Evidence** for a completed AWS or Azure scan. Collection coverage lists each read and its outcome. Open **Snapshot information** to pin a link to the displayed version and see its content hash.

The API builds evidence from the scan's authenticated AWS session. The snapshot uses the same tenant and provider visibility as the scan. Its versioned content is immutable, and collection errors leave scan findings and reports available. Scoped scans that only permit specific resources record skipped account-level network reads.

| Source | Evidence available |
| --- | --- |
| EC2 and optional Cartography staging graph | VPC and subnet placement. Cartography contributes only same-scan, same-account placement, with disagreements shown as evidence gaps. |
| EventBridge | Rule targets, enabled state, retry limits and configured delivery failures. Publisher identity remains an evidence gap. |
| SQS and Lambda | Queue redrive thresholds, event source mapping state and Lambda's separate asynchronous failure destinations. |
| Step Functions | Workflow start, transitions, choices and catches, plus literal Lambda, SQS and nested workflow integrations when their targets resolve. Dynamic targets and unsupported state types appear as gaps. |
| API Gateway | Deployed REST and HTTP stages with supported Lambda proxy integrations. Route IDs include stage, method and path. Unresolved and dynamic targets remain visible as evidence gaps. |
| CloudFront | Ordered path behaviours and their configured API Gateway and standard S3 origins. Ostya joins static S3 behaviours to buckets whose owner and Region match the scan scope via `HeadBucket`. Literal API viewer routes require a matching deployed stage and origin path. Custom domains, origin groups, denied bucket reads and edge code appear as coverage gaps. |
| ELBv2 | Listener forwarding, distinct target groups, registered targets that resolve to inventoried resources, and ACM listener certificates. Zero-weight targets remain inspectable as configuration outside normal weighted selection. Unresolved targets stay visible separately. |
| Supporting AWS configuration | Same-account Lambda execution roles, owner-verified Lambda and ELB security groups, and configured CloudFront aliases and ELB hostnames. DNS records and the permissions granted by a role require their own evidence. |
| AWS Resource Groups Tagging API | Explicit application-tag and CloudFormation-stack membership of supported, already inventoried resources. The snapshot keeps only hashed group identities. |
| Azure Resource Manager | Resource groups, supported regional inventory, VNet and subnet placement, App Service and Functions VNet integration, Private Endpoint targets, and simple Application Gateway rules with an unambiguous App Service backend. See the [pilot coverage map](ostya-hunter-pilot.md#azure-scope). |

Event route collection runs on full AWS scans. It caps listing sizes and requests, records partial coverage and excludes workflow inputs, rule patterns and event payloads. The evidence describes deployed configuration.

Open **View Architecture** from a provider to find its newest eligible scan and scan history. In a saved scan, choose a workload or select resources directly. Select a resource to view matching findings. Select a relationship to inspect its source. The SVG download embeds cloud icons and identifies the scan and diagram version. Compare two saved scans from the same provider to review deployment changes and changes in collection coverage.

The **Generate Architect view** action queues a presentation job against the pinned snapshot. The worker and UI service share a private `OSTYA_ARCHITECT_INTERNAL_TOKEN` of at least 32 characters. Configure `OSTYA_ARCHITECT_BEDROCK_REGION=us-east-1` and set `OSTYA_ARCHITECT_BEDROCK_PROJECT_ID` to the ID of an active named project on Bedrock Mantle for the approved US pilot. The service signs requests as the AWS workload identity. Grant `bedrock-mantle:GetProject`, `bedrock-mantle:ListTagsForResource`, `bedrock-mantle:GetModel` and `bedrock-mantle:CreateInference` on that named project and restrict inference to `openai.gpt-6-luna`. The service requires retention `none` by default. For the approved synthetic pilot, set `OSTYA_ARCHITECT_BEDROCK_RETENTION_MODE=default` and configure the named Mantle project for `default` retention. Before each inference request, the service verifies that the project and the named project's model catalogue both report the configured mode and that the model allows it. The Responses API request sets `store=false`. Configuration evidence and saved diagrams remain available when generation is unavailable. [Bedrock projects](https://docs.aws.amazon.com/bedrock/latest/userguide/projects.html) · [Bedrock retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) · [GPT-6 Luna model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-openai-gpt-6-luna.html)

Use **Create design from this scan** to freeze the workload selection into an editable design. Open **Workloads** to find saved designs. Each edit or validated Architect response creates a revision. **Architectural profiles** sets cloud-specific defaults. Choose an explicit profile or opt out on the revision request. Confirm application behaviour in the design editor when an owner can supply it. The revision records the author, time and supporting resource evidence.

**Sample AWS X-Ray** is optional. The provider role needs `xray:GetTraceSummaries` and `xray:BatchGetTraces`. Ostya queries one selected Lambda function in the chosen Region and time window and prefers a function with Active tracing. The view shows the tracing mode saved with the source scan. In Pass-through mode, Lambda forwards trace context. Application instrumentation can send its own traces. The projection retains timestamped calls between known workload resources. The sample is stored with its source snapshot and shown alongside the configuration sequences. [AWS X-Ray permissions](https://docs.aws.amazon.com/service-authorization/latest/reference/list_awsx-ray.html) · [Lambda tracing modes](https://docs.aws.amazon.com/lambda/latest/dg/services-xray.html)

The [source schema](../api/src/backend/architecture_evidence/evidence-v1.schema.json) and synthetic examples live in the API package. After a schema change, run `scripts/ostya/sync-architecture-contract` to copy the contract to the UI. The manual verification workflow checks that both copies agree.

Deleting a scan removes its snapshots, generation jobs and runtime samples. Editable designs retain their frozen baseline and the original scan identifiers. Provider disconnection or lost provider-group access hides the evidence and designs. Provider or tenant deletion removes the corresponding design records and revisions.

## Investigating Deployed Workloads

Open **Workloads** to see applications from completed Amazon Web Services (AWS) scans. Application tags and CloudFormation stack identities establish membership. A configured route can suggest an additional resource or a connected group. The same application can have separate environment diagrams. Matching names alone never join accounts. Use **Manage** to merge environments, move, split or share resources, and review suggestions. A shared finding contributes once to the total across visible workloads.

Workload diagrams use the [Ostya Architect canvas](../ui/architect-canvas/README.md) with ELK Layered. The production image builds it automatically. For a local UI checkout, build and copy the canvas bundle as described in its README before starting Hunter. Account and region boundaries come from the visible resources. The diagram adds VPC, zone and subnet boundaries when the retained scan establishes placement. Use the arrow to switch orientation, adjust spacing or zoom, and select **Fit diagram** to see the entire deployment.

The default **Overview** combines open, unmuted findings with data categories. Select a node or choose a resource from the list. **Security** and **Data** keep that selection. **View architecture** in a finding, inventory record or discovery report opens the surrounding environment. If several environments match, choose a destination. A user with partial account visibility gets a filtered, read-only diagram. Changing membership requires permission to manage scans and access to every affected account.

**Latest results** resolves verified checks and retained discovery summaries independently of the architecture scan. A later pass for the same check and finding clears that failure. Data coverage belongs to the displayed scope. Samples, partial reads, stale results, unsupported services and unscanned stores leave coverage gaps. Opening a workload starts no content inspection. The [Data Discovery pilot](data-discovery/README.md) covers approved S3 and CloudWatch Logs sources and still requires live validation.

Use **View history** for a read-only view as of a retained scan, editor decision, check or discovery result. The API replays saved membership changes against the available source records using current permissions. Removing a source also removes its evidence from these views. If a revision is unavailable, choose another retained revision.

### Setup and Rollout

1. Apply API migrations through `0112_deployed_workloads`. New scan publication captures the inventory and grouping evidence. To index existing snapshots, run the following in the API container for each tenant. Repeating the command skips indexed snapshots.

   ```sh
   python manage.py index_workloads --tenant <tenant-uuid>
   ```

   Older scans may show a provisional name or **Unassigned** environment. Backfill avoids applying current tags to past scans. Review the evidence before renaming or merging these groups.

2. Check access with a full viewer, a restricted viewer and a scan manager. Compare the visible counts with the source findings. Confirm that a later verified result updates all affected workloads and that a historical link stays read-only. The scan viewer, saved designs and profiles remain separate.
3. To enable automatic layout, configure the existing private Architect endpoint and model controls described above. Set `OSTYA_WORKLOAD_ARCHITECT_TENANTS` on the API and worker to a JSON object mapping tenant UUIDs to a positive job limit per rolling 24 hours, for example `{"00000000-0000-4000-8000-000000000001":10}`. The default empty map disables generation. Restart the API and worker after a change.
4. Open an eligible environment as a scan manager. The diagram appears immediately. The worker sends aliases, resource types and connections to Architect. It checks permissions and the graph again before saving a layout. Opening another tab or updating findings reuses the same layout. Oversized diagrams use expandable groups. If the grouped overview exceeds 20 nodes or 30 links, or generation fails, the scan layout remains available.

To stop automatic generation, remove the tenant from the map and restart both services. Existing validated layouts remain bound to the same graph. To roll back the UI and API, restore the prior application images together and retain the workload tables for recovery. Test live account connections, coverage and model access in an authorized pilot before enabling generation broadly.

## Release and roll back

Follow the [Hunter staging guide](ostya-hunter-staging.md) to choose a release candidate, verify the running services and record acceptance.

Use the local build and fixture smoke for routine development. Run the **Ostya foundation** workflow manually to build the images, run the Architecture API suite against PostgreSQL, and verify the branded fixture in the browser. To publish a verified commit, run the workflow from the default branch with its publish input selected. It tags the tested API, UI and MCP images using the fork commit and writes a release manifest containing the commit, upstream revision and registry digests. Publishing uses the repository owner's GitHub Container Registry packages.

Download the `ostya-release.json` artifact and set the image references from it.

```sh
export OSTYA_RELEASE_API_IMAGE="$(jq -r .images.api ostya-release.json)"
export OSTYA_RELEASE_UI_IMAGE="$(jq -r .images.ui ostya-release.json)"
export OSTYA_RELEASE_MCP_IMAGE="$(jq -r .images.mcp ostya-release.json)"
scripts/ostya/stack release config --images
scripts/ostya/stack release up -d --wait --no-build
```

Before promotion, keep a backup of PostgreSQL, graph data, report storage and the matching runtime secret material. Check the release's Django migrations and compatibility with the previously deployed API and worker. For an image rollback, load the earlier tested manifest and recreate the services as one set. If a migration makes the previous app incompatible, use the database rollback or restore procedure reviewed for that release.

Run the [pilot acceptance procedure](ostya-hunter-pilot.md) against the selected release images and keep its evidence with the release manifest. The [story verification record](ostya-hunter-verification.md) identifies the local and live results for each story.

## Maintain the upstream fork

The pinned release base is `revision` in [ostya-upstream.json](../ostya-upstream.json). `sourceReviewRevision` records the upstream commit used for the original source review. Keep the review pin and the current fork commit separate from the release base when applying updates.

```sh
git remote add upstream https://github.com/prowler-cloud/prowler.git
git fetch upstream master
git switch -c maintenance/pull-upstream
git merge --no-ff upstream/master
```

Update the baseline to the upstream commit actually integrated. Review API and SDK dependency compatibility together, since the worker imports fork source over the API's locked dependencies. Check licenses and assets, CI runner and action pins, API migrations, scanner check IDs, provider fixtures and Cartography schema compatibility. Verify app and worker image provenance, the fixture scan and the report and UI branding before merging. Keep the previous manifest for rollback.
