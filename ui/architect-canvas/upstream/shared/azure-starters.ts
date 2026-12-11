import type { ArchitectDesign } from "./architecture.ts";
import { starter } from "./starter-design.ts";

// App-owned examples use only the canonical Azure catalogue. Workspace region
// and architectural profiles remain outside these illustrative designs.
export const azureStarters: readonly ArchitectDesign[] = [
  starter("azure_serverless_web", "Serverless customer portal",
    "A static customer portal with customer identity, a managed API gateway and serverless application data.",
    ["The browser obtains customer tokens through Microsoft Entra External ID and presents them to API Management.", "API functions use Flex Consumption and managed identities for data access."],
    [["web", "Customer experience"], ["api", "Authenticated API"], ["data", "Application data"]], [
      ["users", "Portal customers", null, null, "Browser clients", "Load the portal and call its API using an identity token.", "Define sign-in journeys, accessibility and session expiry."],
      ["web", "Azure Static Web Apps", "azure-static-web-apps", "web", "Static frontend", "Delivers the portal's frontend assets to customer browsers.", "Configure custom domains, release environments and security headers."],
      ["identity", "Microsoft Entra External ID", "azure-external-id", "web", "Customer authentication", "Issues customer access tokens for the portal's registered API.", "Define tenant configuration, MFA, consent and the API audience."],
      ["gateway", "Azure API Management", "azure-api-management", "api", "API entry point", "Validates token issuer and audience before forwarding API requests.", "Define authorization policies, rate limits and backend access controls."],
      ["logic", "Azure Functions API", "azure-functions", "api", "Flex Consumption API", "Runs request handlers that enforce customer-specific access to records.", "Use managed identity, validate input and bound concurrency and timeouts."],
      ["records", "Azure Cosmos DB", "azure-cosmos-db", "data", "Customer records", "Stores portal records using partition keys matched to access patterns.", "Define tenant isolation, consistency, throughput and backup requirements."],
    ], [["users", "web", "HTTPS assets"], ["users", "identity", "Sign in"], ["users", "gateway", "HTTPS with token"], ["gateway", "logic", "Authorized requests"], ["logic", "records", "Read and write"]]),

  starter("azure_business_app", "Private business application",
    "A business web application with a controlled edge entry, private database connectivity and managed secret access.",
    ["Front Door Premium reaches an App Service private origin through Private Link.", "App Service VNet integration reaches SQL and Key Vault private endpoints; private DNS must be configured."],
    [["entry", "Controlled web entry"], ["app", "Application service"], ["private", "Private dependencies"]], [
      ["users", "Business users", null, null, "Authenticated staff", "Use the business application through the controlled HTTPS entry point.", "Configure workforce identity, application roles and session controls."],
      ["edge", "Azure Front Door Premium", "azure-front-door", "entry", "Edge routing and protection", "Routes application traffic to the private App Service origin.", "Configure WAF policies, TLS, origin approval and access restrictions."],
      ["app", "Azure App Service", "azure-app-service", "app", "Business application", "Runs application code with VNet integration and a managed identity.", "Select an appropriate plan and define scaling, deployments and outbound access."],
      ["database", "Azure SQL Database", "azure-sql-database", "private", "Business records", "Stores relational business data behind a private endpoint.", "Disable public data access and test identity permissions, backups and recovery."],
      ["vault", "Azure Key Vault", "azure-key-vault", "private", "Secret and certificate access", "Provides the application's required secrets through managed-identity authorization.", "Restrict data-plane roles, configure rotation and resolve private DNS."],
      ["insights", "Azure Application Insights", "azure-application-insights", "app", "Application telemetry", "Collects application traces, dependencies and request failures.", "Filter sensitive data and define sampling, retention and actionable alerts."],
    ], [["users", "edge", "HTTPS"], ["edge", "app", "Private origin"], ["app", "database", "Private endpoint"], ["app", "vault", "Managed identity"], ["app", "insights", "Request telemetry"]]),

  starter("azure_aks_storefront", "AKS commerce platform",
    "A Kubernetes storefront with managed ingress, a private image registry and separate relational and cache dependencies.",
    ["AKS runs application replicas across availability zones where the selected region and tier support them.", "The application handles cache misses and invalidation; PostgreSQL remains the system of record."],
    [["entry", "Storefront ingress"], ["containers", "Container platform"], ["data", "Private data services"]], [
      ["shoppers", "Storefront shoppers", null, null, "Commerce clients", "Browse products and submit checkout requests over HTTPS.", "Define peak traffic, payment boundaries and customer authentication."],
      ["gateway", "Azure Application Gateway", "azure-application-gateway", "entry", "Application ingress", "Routes HTTPS traffic to healthy storefront workloads in AKS.", "Configure WAF, certificates, probes and the supported ingress integration."],
      ["cluster", "Azure Kubernetes Service", "azure-aks", "containers", "Storefront workloads", "Runs containerized storefront and order services with workload identities.", "Define network policy, pod disruption budgets, resource limits and upgrades."],
      ["images", "Azure Container Registry", "azure-container-registry", "containers", "Reviewed container images", "Stores the versioned container images pulled by the cluster.", "Grant scoped pull access and deploy reviewed images pinned by digest."],
      ["database", "Azure Database for PostgreSQL", "azure-postgresql", "data", "Commerce records", "Stores product and order records using private network connectivity.", "Validate zone-redundant HA availability, connection pooling and recovery objectives."],
      ["cache", "Azure Managed Redis", "azure-managed-redis", "data", "Product read cache", "Caches frequently accessed product data independently of persistent records.", "Define TTLs, invalidation, authentication and private connectivity."],
    ], [["shoppers", "gateway", "HTTPS"], ["gateway", "cluster", "Storefront requests"], ["cluster", "images", "Pull approved images"], ["cluster", "database", "Orders and cache misses"], ["cluster", "cache", "Cached product reads"]]),

  starter("azure_order_fulfilment", "Asynchronous order fulfilment",
    "An order API buffers accepted work in Service Bus, with independent fulfilment and notification subscribers.",
    ["A Service Bus topic uses separate subscriptions for fulfilment and notifications, each with a dead-letter subqueue.", "Consumers enforce idempotency and reconcile persistence with message publication."],
    [["intake", "Order intake"], ["messaging", "Durable messaging"], ["consumers", "Independent consumers"]], [
      ["gateway", "Azure API Management", "azure-api-management", "intake", "Order API", "Validates authenticated order requests before invoking intake logic.", "Define request schemas, authorization and client idempotency keys."],
      ["intake", "Azure Functions order intake", "azure-functions", "intake", "Flex Consumption intake", "Validates order requests and publishes accepted work to Service Bus.", "Define durable acceptance, publication retries and reconciliation for partial failures."],
      ["bus", "Azure Service Bus topic", "azure-service-bus", "messaging", "Order fan-out", "Maintains separate durable subscriptions for order fulfilment and notifications.", "Configure delivery counts, lock renewal and dead-letter monitoring per subscription."],
      ["worker", "Azure Functions fulfilment", "azure-functions", "consumers", "Flex Consumption worker", "Processes fulfilment subscription messages and updates order state.", "Use idempotent handlers, bounded concurrency and explicit settlement behaviour."],
      ["orders", "Azure Cosmos DB orders", "azure-cosmos-db", "consumers", "Order status", "Stores versioned order state and processing deduplication keys.", "Use conditional writes and define partitioning and recovery policies."],
      ["notify", "Azure Logic Apps notifications", "azure-logic-apps", "consumers", "Notification workflow", "Consumes the notification subscription and calls an approved delivery connector.", "Define recipient consent, connector authorization and duplicate-notification handling."],
      ["dead", "Service Bus dead-letter subqueue", "azure-service-bus", "messaging", "Failed message isolation", "Retains messages that exceed the fulfilment subscription's delivery policy.", "Alarm on dead-letter counts and define an authorized replay process."],
    ], [["gateway", "intake", "Invoke"], ["intake", "bus", "Accepted order"], ["bus", "worker", "Fulfilment subscription"], ["worker", "orders", "Update status"], ["bus", "notify", "Notification subscription"], ["bus", "dead", "Dead-letter after retries"]]),

  starter("azure_partner_integration", "Partner integration hub",
    "A partner-facing integration hub validates incoming messages, translates business formats and delivers work to internal systems.",
    ["Logic Apps orchestrates partner workflows while Functions implements custom message transformations.", "Each partner has an explicit authentication, schema-versioning and replay policy."],
    [["entry", "Partner API"], ["integration", "Workflow and transformation"], ["delivery", "Internal delivery"]], [
      ["partners", "Partner systems", null, null, "External integrations", "Submit authorized business messages using the agreed API contract.", "Define partner identity, signing requirements, quotas and data-sharing boundaries."],
      ["gateway", "Azure API Management", "azure-api-management", "entry", "Partner gateway", "Authenticates partners and applies API-level validation and throttling.", "Version contracts and use partner-specific authorization and usage policies."],
      ["workflow", "Azure Logic Apps", "azure-logic-apps", "integration", "Integration orchestration", "Coordinates message transformation, archival and durable delivery.", "Define connector credentials, bounded retries and failure reconciliation."],
      ["transform", "Azure Functions transformation", "azure-functions", "integration", "Flex Consumption transform", "Maps validated partner payloads into the internal business schema.", "Test schema compatibility and reject malformed or unsupported message versions."],
      ["archive", "Azure Blob Storage archive", "azure-storage", "integration", "Message provenance", "Stores original and transformed messages with correlation identifiers.", "Classify sensitive fields and define retention and replay permissions."],
      ["queue", "Azure Service Bus queue", "azure-service-bus", "delivery", "Internal delivery buffer", "Buffers transformed work until the internal system can process it.", "Set duplicate detection, lock handling and dead-letter alerting."],
      ["erp", "Internal ERP system", null, null, "Business system consumer", "Receives queued business messages through an authorized adapter.", "Define network access, acknowledgements and idempotent business updates."],
    ], [["partners", "gateway", "Authenticated API"], ["gateway", "workflow", "Validated message"], ["workflow", "transform", "Map business schema"], ["workflow", "archive", "Archive message versions"], ["workflow", "queue", "Enqueue transformed work"], ["queue", "erp", "Adapter receives messages"]]),

  starter("azure_telemetry", "Streaming telemetry platform",
    "High-volume telemetry is processed for current device state while an independent capture path preserves the raw event stream.",
    ["Telemetry producers use scoped Event Hubs access; device provisioning and gateway management are outside this view.", "Event Hubs Capture archives records independently of the Functions consumer group."],
    [["ingest", "Telemetry ingestion"], ["live", "Current state"], ["history", "Historical archive"]], [
      ["sources", "Telemetry gateways", null, null, "Event producers", "Publish timestamped device measurements through authorized gateway connections.", "Define event contracts, producer credentials and offline buffering."],
      ["hub", "Azure Event Hubs", "azure-event-hubs", "ingest", "Partitioned event stream", "Buffers telemetry for stream consumers and independent Capture archival.", "Choose partition keys, throughput, retention and consumer-group isolation."],
      ["process", "Azure Functions stream processor", "azure-functions", "live", "Flex Consumption consumer", "Processes event batches and derives the latest state for each device.", "Handle duplicates, late events, checkpointing and failed-batch isolation."],
      ["state", "Azure Cosmos DB device state", "azure-cosmos-db", "live", "Latest device measurements", "Stores the latest accepted measurements and processing timestamps.", "Prevent stale updates with conditional writes and define TTL and partitioning."],
      ["archive", "Azure Blob Storage capture", "azure-storage", "history", "Raw telemetry archive", "Stores event batches written by Event Hubs Capture for replay and analysis.", "Configure Capture permissions, file layout, encryption and lifecycle retention."],
      ["monitor", "Azure Monitor", "azure-monitor", "live", "Pipeline health", "Observes ingestion, processing failures and stream-consumer lag.", "Set actionable alerts and distinguish pipeline health from device business alerts."],
    ], [["sources", "hub", "Publish measurements"], ["hub", "process", "Event Hubs trigger"], ["process", "state", "Conditional state updates"], ["hub", "archive", "Event Hubs Capture"], ["process", "monitor", "Processing telemetry"], ["hub", "monitor", "Ingestion metrics"]]),

  starter("azure_knowledge_search", "Enterprise knowledge assistant",
    "A knowledge assistant retrieves authorized document passages and uses a model to draft source-grounded answers.",
    ["Ingestion extracts text, chunks documents and creates embeddings before indexing; query code performs the corresponding embedding step.", "Document-level authorization and citation validation are application responsibilities, not guaranteed by retrieval or model output."],
    [["ingestion", "Document ingestion"], ["retrieval", "Search and generation"], ["app", "Question answering"]], [
      ["documents", "Azure Blob Storage documents", "azure-storage", "ingestion", "Approved knowledge sources", "Stores versioned documents approved for use by the assistant.", "Define ownership, classification, access metadata and deletion propagation."],
      ["events", "Azure Event Grid", "azure-event-grid", "ingestion", "Document change events", "Routes document creation events to the ingestion function.", "Handle duplicate events and configure retry and dead-letter destinations."],
      ["ingest", "Azure Functions ingestion", "azure-functions", "ingestion", "Flex Consumption indexer", "Extracts text, chunks content, obtains embeddings and updates the search index.", "Preserve source versions and access metadata and validate unsupported file types."],
      ["search", "Azure AI Search", "azure-ai-search", "retrieval", "Hybrid document retrieval", "Indexes document chunks, embeddings and authorization metadata for retrieval.", "Filter every query by document permissions and assess retrieval relevance."],
      ["model", "Azure OpenAI", "azure-openai", "retrieval", "Embeddings and answer generation", "Creates embeddings and drafts answers from selected document passages.", "Select regional model deployments and evaluate groundedness and prompt-injection handling."],
      ["app", "Azure App Service assistant", "azure-app-service", "app", "Authenticated assistant API", "Authorizes questions, retrieves permitted passages and assembles cited answers.", "Implement workforce sign-in, source checks, request limits and abstention behaviour."],
      ["users", "Knowledge users", null, null, "Authorized readers", "Ask questions and inspect the document sources returned with an answer.", "Define feedback, source visibility and escalation when an answer is uncertain."],
    ], [["documents", "events", "Blob created"], ["events", "ingest", "Ingestion event"], ["documents", "ingest", "Source document bytes"], ["ingest", "model", "Create embeddings"], ["ingest", "search", "Index chunks and permissions"], ["users", "app", "Authenticated questions"], ["app", "search", "Authorized retrieval"], ["app", "model", "Query embedding and grounded answer"]]),

  starter("azure_document_workflow", "Document review workflow",
    "Uploaded documents enter a durable validation workflow, with separate result storage and an explicit human-review stage.",
    ["Logic Apps coordinates validation, records state and waits for an authenticated reviewer decision through an approved connector.", "Upload and result storage use separate containers so output writes do not retrigger ingestion."],
    [["intake", "Document intake"], ["workflow", "Validation and review"], ["results", "Processed records"]], [
      ["uploads", "Azure Blob Storage uploads", "azure-storage", "intake", "Original documents", "Stores documents received through an authenticated upload path.", "Define file limits, malware screening, access scope and retention."],
      ["events", "Azure Event Grid", "azure-event-grid", "intake", "Upload routing", "Sends object-created events to the document workflow.", "Filter the upload container and configure event delivery failure handling."],
      ["workflow", "Azure Logic Apps review", "azure-logic-apps", "workflow", "Durable review orchestration", "Coordinates validation, reviewer decisions and result publication.", "Define reviewer authentication, decision expiry and duplicate-upload handling."],
      ["validate", "Azure Functions validation", "azure-functions", "workflow", "Flex Consumption validation", "Reads documents and checks their content against defined business rules.", "Reject unsupported formats and keep validation evidence and rule versions."],
      ["reviewers", "Document reviewers", null, null, "Human decision makers", "Review validation evidence and explicitly accept or reject the document.", "Define separation of duties and an authenticated, auditable decision path."],
      ["records", "Azure Cosmos DB review status", "azure-cosmos-db", "results", "Review audit trail", "Stores document versions, validation outcomes and reviewer decisions.", "Use conditional state transitions and preserve decision provenance."],
      ["output", "Azure Blob Storage results", "azure-storage", "results", "Approved document outputs", "Stores approved output documents separately from upload events.", "Bind outputs to reviewed source versions and restrict download access."],
    ], [["uploads", "events", "Blob created"], ["events", "workflow", "Start review"], ["workflow", "validate", "Validate source"], ["uploads", "validate", "Source document bytes"], ["workflow", "reviewers", "Request and await decision"], ["workflow", "records", "Persist review state"], ["workflow", "output", "Publish approved result"]]),

  starter("azure_multitenant_saas", "Multitenant SaaS platform",
    "A shared SaaS application combines customer identity, tenant-aware API policies and explicitly isolated relational data access.",
    ["Tenant identity is derived from verified claims and server-side membership, never from an untrusted request header alone.", "The illustrated shared SQL deployment requires an explicit tenant-isolation design and per-tenant restore strategy."],
    [["entry", "SaaS entry points"], ["app", "Tenant-aware application"], ["data", "Shared data services"]], [
      ["tenants", "Customer organizations", null, null, "Tenant users", "Access the SaaS application with organization-scoped memberships.", "Define tenant onboarding, invitation and offboarding processes."],
      ["identity", "Microsoft Entra External ID", "azure-external-id", "entry", "Customer identity", "Authenticates customers and issues tokens for the SaaS API.", "Validate issuer and audience and resolve organization membership server-side."],
      ["edge", "Azure Front Door", "azure-front-door", "entry", "SaaS edge routing", "Routes customer traffic to the application gateway API.", "Configure TLS, origin restrictions, WAF and tenant custom-domain requirements."],
      ["gateway", "Azure API Management", "azure-api-management", "app", "Tenant API policies", "Validates tokens and applies tenant-aware rate limits before forwarding requests.", "Prevent direct backend bypass and enforce quotas using verified tenant context."],
      ["app", "Azure App Service SaaS API", "azure-app-service", "app", "Tenant authorization", "Checks organization membership on every operation and scopes all data access.", "Test cross-tenant access, background jobs and noisy-neighbour controls."],
      ["database", "Azure SQL Database tenants", "azure-sql-database", "data", "Tenant records", "Stores records with enforced tenant boundaries and audited access.", "Choose database-per-tenant or tested row isolation and define restore requirements."],
      ["cache", "Azure Managed Redis sessions", "azure-managed-redis", "data", "Tenant-scoped cache", "Caches application reads with explicit tenant-specific key namespaces.", "Enforce tenant key isolation, expiry, invalidation and memory quotas."],
    ], [["tenants", "identity", "Sign in"], ["tenants", "edge", "HTTPS with token"], ["edge", "gateway", "API requests"], ["gateway", "app", "Verified tenant context"], ["app", "database", "Tenant-scoped queries"], ["app", "cache", "Tenant-scoped keys"]]),

  starter("azure_container_delivery", "Container delivery platform",
    "A reviewed delivery pipeline builds container images, promotes immutable releases and monitors workloads running on AKS.",
    ["Release promotion requires reviewed pipeline definitions and an explicit environment approval.", "Pipeline and cluster identities receive separate, narrowly scoped registry and deployment permissions."],
    [["delivery", "Build and release"], ["runtime", "Application runtime"], ["observability", "Operational evidence"]], [
      ["developers", "Application developers", null, null, "Source contributors", "Submit source changes for code review before the build pipeline runs.", "Protect branches and separate contribution access from release approval."],
      ["pipeline", "Azure DevOps pipelines", "azure-devops", "delivery", "Reviewed build and promotion", "Builds tested images and promotes approved image digests to the cluster.", "Use workload identity federation, isolated build agents and environment approvals."],
      ["registry", "Azure Container Registry", "azure-container-registry", "delivery", "Immutable image releases", "Stores container images associated with reviewed source revisions.", "Scan images, scope push and pull rights and retain release provenance."],
      ["cluster", "Azure Kubernetes Service", "azure-aks", "runtime", "Application workloads", "Pulls the approved image digest and runs the deployed application replicas.", "Configure rollout limits, workload identity, network policy and rollback procedures."],
      ["insights", "Azure Application Insights", "azure-application-insights", "observability", "Application instrumentation", "Collects instrumented request traces and dependency failures from the application.", "Validate telemetry ingestion and filter secrets and personal information."],
      ["logs", "Azure Log Analytics", "azure-log-analytics", "observability", "Operational log workspace", "Stores configured container logs and application telemetry for investigation.", "Set collection rules, access controls, retention and query cost limits."],
    ], [["developers", "pipeline", "Reviewed source change"], ["pipeline", "registry", "Push tested image"], ["pipeline", "cluster", "Approved digest rollout"], ["cluster", "registry", "Pull image by digest"], ["cluster", "insights", "Application traces"], ["cluster", "logs", "Configured container logs"], ["insights", "logs", "Workspace-based telemetry"]]),
];

export function randomAzureStarter(): ArchitectDesign {
  return structuredClone(azureStarters[Math.floor(Math.random() * azureStarters.length)]!);
}
