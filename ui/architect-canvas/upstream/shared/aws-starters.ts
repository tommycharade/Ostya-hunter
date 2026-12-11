import type { ArchitectDesign } from "./architecture.ts";
import { starter } from "./starter-design.ts";

// App-owned examples, not generated designs or infrastructure approvals. Keep
// region/profile selection outside the catalogue so workspace defaults apply.
export const awsStarters: readonly ArchitectDesign[] = [
  starter("serverless_web", "Serverless web application",
    "A web application with edge-delivered static assets, authenticated API requests and serverless data storage.",
    ["The browser obtains Cognito tokens and sends them to an API Gateway authorizer.", "Static assets use a private S3 origin with CloudFront origin access control."],
    [["delivery", "Web delivery"], ["api", "Authenticated API"], ["data", "Application data"]], [
      ["users", "Web users", null, null, "Browser client", "Loads the frontend and calls the API with an identity token.", "Define user journeys, accessibility and session handling."],
      ["edge", "Amazon CloudFront", "cloudfront", "delivery", "Edge delivery", "Delivers the static frontend from a private S3 origin.", "Configure TLS, origin access control and cache invalidation."],
      ["assets", "Amazon S3 web assets", "s3", "delivery", "Static frontend", "Stores versioned HTML, scripts and styles without public bucket access.", "Block public access and define release rollback and cache headers."],
      ["identity", "Amazon Cognito", "cognito", "api", "User identity", "Issues user tokens for the application's API requests.", "Define sign-up policy, MFA and token expiry; configure the API authorizer."],
      ["gateway", "Amazon API Gateway", "api-gateway", "api", "API entry point", "Validates tokens and routes requests to application functions.", "Configure authorization, input validation, throttling and CORS."],
      ["logic", "AWS Lambda API", "lambda", "api", "Application logic", "Processes authenticated requests and enforces record-level access.", "Scope IAM permissions and validate tenant boundaries and concurrency."],
      ["records", "Amazon DynamoDB", "dynamodb", "data", "Application records", "Stores application records using keys designed for the request patterns.", "Define indexes, conditional writes, recovery and capacity assumptions."],
    ], [["users", "edge", "HTTPS"], ["edge", "assets", "Private origin"], ["users", "identity", "Sign in"], ["users", "gateway", "HTTPS with token"], ["identity", "gateway", "Token authorizer"], ["gateway", "logic", "Invoke"], ["logic", "records", "Read and write"]]),

  starter("container_commerce", "Container commerce platform",
    "A container-based storefront with private application services, a relational product catalogue and a separate read cache.",
    ["Fargate tasks run in private subnets across two availability zones behind an Application Load Balancer.", "The application manages cache misses and invalidation; the cache does not query the database."],
    [["entry", "Public entry"], ["compute", "Private application subnets"], ["data", "Private data subnets"]], [
      ["buyers", "Shoppers", null, null, "Storefront clients", "Browse products and submit checkout requests over HTTPS.", "Define peak traffic and payment-provider boundaries."],
      ["edge", "Amazon CloudFront", "cloudfront", "entry", "Storefront delivery", "Caches suitable storefront responses and forwards dynamic requests.", "Exclude personalized and checkout responses from shared caching."],
      ["gateway", "Application Load Balancer", "elb", "entry", "HTTP routing", "Routes healthy requests to the private storefront service.", "Configure TLS, health checks and restricted task security groups."],
      ["store", "AWS Fargate storefront", "fargate", "compute", "Container service", "Runs storefront containers using ECS on Fargate across two zones.", "Define autoscaling, task IAM, network egress and rolling-deployment limits."],
      ["cache", "Amazon ElastiCache", "elasticache", "data", "Product read cache", "Caches product reads while the application owns expiry and cache misses.", "Require encryption, access controls and an explicit invalidation strategy."],
      ["database", "Amazon RDS PostgreSQL", "rds", "data", "Commerce system of record", "Stores products and orders in a private Multi-AZ relational database.", "Validate transactions, connection limits, backups and failover objectives."],
      ["media", "Amazon S3 product media", "s3", "data", "Product images", "Stores product images delivered through CloudFront as a separate origin.", "Use origin access control, versioning and explicit upload permissions."],
    ], [["buyers", "edge", "HTTPS"], ["edge", "gateway", "Dynamic requests"], ["edge", "media", "Private media origin"], ["gateway", "store", "Healthy targets"], ["store", "cache", "Cached reads"], ["store", "database", "Orders and cache misses"]]),

  starter("event_orders", "Event-driven order fulfilment",
    "Order intake publishes business events, with a buffered fulfilment worker and a separate notification consumer.",
    ["Consumers must tolerate duplicate events and implement idempotent processing.", "Order persistence and event publication require a transactional outbox or an equivalent reconciliation strategy."],
    [["intake", "Order intake"], ["events", "Event routing"], ["fulfilment", "Independent consumers"]], [
      ["gateway", "Amazon API Gateway", "api-gateway", "intake", "Order endpoint", "Accepts authenticated order requests for the intake function.", "Define authorization, request validation and client idempotency keys."],
      ["intake", "AWS Lambda order intake", "lambda", "intake", "Order validation", "Validates orders and publishes accepted-order events.", "Reconcile persistence and event publication so accepted orders cannot disappear."],
      ["bus", "Amazon EventBridge", "eventbridge", "events", "Business event bus", "Routes accepted-order events to fulfilment and notification consumers.", "Version event schemas and configure target retries and delivery-failure queues."],
      ["queue", "Amazon SQS order queue", "sqs", "events", "Fulfilment buffer", "Buffers orders for Lambda's event source mapping.", "Set visibility timeout, partial batch responses and a redrive policy."],
      ["worker", "AWS Lambda fulfilment", "lambda", "fulfilment", "Order worker", "Processes queued orders and records fulfilment state.", "Make processing idempotent and bound concurrency for downstream services."],
      ["orders", "Amazon DynamoDB orders", "dynamodb", "fulfilment", "Order status", "Stores order state and processing deduplication keys.", "Use conditional updates and define retention and recovery policies."],
      ["notify", "AWS Lambda notifications", "lambda", "fulfilment", "Notification consumer", "Handles accepted-order events independently of fulfilment.", "Define recipient consent, delivery integration and retry behaviour."],
      ["dead", "Amazon SQS dead-letter queue", "sqs", "events", "Failed order isolation", "Retains orders that exceed the fulfilment queue's retry policy.", "Alarm on queue depth and define a reviewed replay procedure."],
    ], [["gateway", "intake", "Invoke"], ["intake", "bus", "Order accepted"], ["bus", "queue", "Fulfilment route"], ["queue", "worker", "Event source mapping"], ["worker", "orders", "Update status"], ["bus", "notify", "Notification route"], ["queue", "dead", "Redrive after retries"]]),

  starter("document_processing", "Intelligent document processing",
    "Uploaded documents trigger a workflow that extracts text, checks results and stores structured records for review.",
    ["The workflow uses the asynchronous Textract job APIs and waits for completion before retrieving results.", "Low-confidence extraction requires a separate human-review process."],
    [["ingest", "Document intake"], ["processing", "Extraction workflow"], ["results", "Reviewable results"]], [
      ["uploads", "Amazon S3 documents", "s3", "ingest", "Private document store", "Receives documents through an authenticated upload path.", "Define malware screening, encryption, file limits and retention."],
      ["events", "Amazon EventBridge", "eventbridge", "ingest", "Upload events", "Routes S3 object-created events to the processing workflow.", "Filter prefixes to prevent output writes from restarting the workflow."],
      ["workflow", "AWS Step Functions", "step-functions", "processing", "Extraction orchestration", "Starts extraction jobs, waits for completion and coordinates result validation.", "Define wait states, bounded retries, timeouts and duplicate-upload handling."],
      ["extract", "Amazon Textract", "textract", "processing", "Text and field extraction", "Extracts document text, forms and tables using asynchronous jobs.", "Confirm supported document types and measure extraction confidence."],
      ["validate", "AWS Lambda validation", "lambda", "processing", "Business validation", "Checks extracted values against business rules and flags uncertain results.", "Validate schemas and route low-confidence fields to human review."],
      ["records", "Amazon DynamoDB results", "dynamodb", "results", "Structured results", "Stores extracted fields, confidence values and review status.", "Keep provenance and document versions with each result."],
      ["notify", "Amazon SNS review alerts", "sns", "results", "Reviewer notifications", "Notifies subscribed reviewers when validated processing results are ready.", "Avoid sensitive document contents in notifications and confirm delivery policies."],
    ], [["uploads", "events", "Object created"], ["events", "workflow", "Start execution"], ["workflow", "extract", "Start and retrieve job"], ["extract", "uploads", "Read document"], ["workflow", "validate", "Validate extracted fields"], ["validate", "records", "Persist results"], ["workflow", "notify", "Review required"]]),

  starter("video_delivery", "Video on demand",
    "A media pipeline transcodes uploaded videos into streaming renditions and delivers them through a private edge origin.",
    ["A Lambda function submits MediaConvert jobs; outputs and uploads use separate buckets.", "Private content requires a playback authorization flow and signed CloudFront access."],
    [["production", "Media processing"], ["delivery", "Playback delivery"]], [
      ["source", "Amazon S3 source videos", "s3", "production", "Original media", "Stores uploaded source videos for transcoding.", "Validate uploads and restrict source-bucket access and lifecycle retention."],
      ["submit", "AWS Lambda job submission", "lambda", "production", "Transcode submission", "Submits an idempotent MediaConvert job when a source object arrives.", "Use bounded retries and prevent duplicate jobs for the same object version."],
      ["transcode", "AWS Elemental MediaConvert", "elemental-mediaconvert", "production", "Video transcoding", "Reads source media and creates adaptive streaming renditions.", "Define codecs, output presets, job limits and content-protection requirements."],
      ["output", "Amazon S3 renditions", "s3", "delivery", "Playback origin", "Stores manifests and video segments separately from source uploads.", "Block public access and configure CloudFront origin access control."],
      ["edge", "Amazon CloudFront", "cloudfront", "delivery", "Streaming delivery", "Serves video manifests and segments from the private rendition bucket.", "Set cache policies, TLS and signed-access rules for private media."],
      ["viewers", "Video viewers", null, null, "Playback clients", "Request manifests and video segments through the edge distribution.", "Test adaptive playback, supported devices and regional delivery requirements."],
    ], [["source", "submit", "Object-created notification"], ["submit", "transcode", "Create job"], ["transcode", "source", "Read original"], ["transcode", "output", "Write renditions"], ["edge", "output", "Private origin"], ["viewers", "edge", "HTTPS playback"]]),

  starter("iot_telemetry", "Connected device telemetry",
    "Device telemetry flows through IoT rules into durable stream ingestion, with separate alerting and historical storage paths.",
    ["Devices use per-device certificates and topic-scoped IoT policies.", "An IoT rule forwards telemetry to Kinesis and a Lambda consumer detects alert conditions."],
    [["ingest", "Device ingestion"], ["realtime", "Live processing"], ["archive", "Telemetry archive"]], [
      ["devices", "Connected devices", null, null, "Telemetry producers", "Publish measurements to authenticated MQTT topics.", "Define provisioning, certificate rotation and offline buffering."],
      ["iot", "AWS IoT Core", "iot-core", "ingest", "Device gateway and rules", "Authenticates devices and routes telemetry with an IoT rule.", "Limit certificates to device-specific topics and handle rule-action failures."],
      ["stream", "Amazon Kinesis Data Streams", "kinesis-data-streams", "ingest", "Telemetry buffer", "Retains ordered records within each partition for independent consumers.", "Choose partition keys, retention and capacity for fleet traffic."],
      ["detect", "AWS Lambda alert detection", "lambda", "realtime", "Threshold evaluation", "Reads stream batches and identifies measurements requiring attention.", "Define late-data handling, idempotency and failed-batch isolation."],
      ["alerts", "Amazon SNS device alerts", "sns", "realtime", "Alert fan-out", "Publishes device alerts to explicitly configured subscribers.", "Deduplicate noisy alerts and define escalation and delivery retries."],
      ["delivery", "Amazon Data Firehose", "data-firehose", "archive", "Archive delivery", "Consumes the stream and buffers telemetry for S3 delivery.", "Configure buffering, compression and failed-delivery handling."],
      ["history", "Amazon S3 telemetry", "s3", "archive", "Historical measurements", "Stores partitioned telemetry for later analysis.", "Define partition layout, encryption, retention and access controls."],
    ], [["devices", "iot", "MQTT with TLS"], ["iot", "stream", "IoT rule action"], ["stream", "detect", "Event source mapping"], ["detect", "alerts", "Threshold breached"], ["stream", "delivery", "Stream source"], ["delivery", "history", "Buffered objects"]]),

  starter("streaming_analytics", "Live streaming analytics",
    "Application events feed stateful windowed analytics, with a separate archive for replay and historical analysis.",
    ["Flink checkpoints and window semantics must be configured for the workload.", "The stream and processing application require explicit scaling and lag monitoring."],
    [["ingest", "Event ingestion"], ["analytics", "Live analytics"], ["archive", "Historical archive"]], [
      ["producers", "Application event producers", null, null, "Event sources", "Publish timestamped business or usage events to the ingestion stream.", "Define event contracts, partition keys and producer retries."],
      ["stream", "Amazon Kinesis Data Streams", "kinesis-data-streams", "ingest", "Replayable event stream", "Buffers events for independent live and archive consumers.", "Choose retention and capacity and monitor iterator age."],
      ["flink", "Managed Service for Apache Flink", "managed-service-for-apache-flink", "analytics", "Windowed processing", "Aggregates streaming events using stateful event-time windows.", "Configure checkpoints, watermarks, late events and recovery tests."],
      ["index", "Amazon OpenSearch Service", "opensearch-service", "analytics", "Searchable aggregates", "Indexes analytics results for low-latency exploration.", "Define document IDs, index lifecycle, private access and capacity."],
      ["analysts", "Analytics users", null, null, "Dashboard consumers", "Explore indexed aggregates using an authenticated dashboard path.", "Provide an authorized network path and restrict dataset access."],
      ["delivery", "Amazon Data Firehose", "data-firehose", "archive", "Raw event delivery", "Buffers a second stream-consumer path into S3 objects.", "Configure independent delivery retries and error-prefix monitoring."],
      ["archive", "Amazon S3 event archive", "s3", "archive", "Replay source", "Stores raw events for audit, reprocessing and historical queries.", "Define retention, partitioning and a tested replay procedure."],
    ], [["producers", "stream", "Publish events"], ["stream", "flink", "Streaming source"], ["flink", "index", "Index aggregates"], ["analysts", "index", "Query dashboards"], ["stream", "delivery", "Independent consumer"], ["delivery", "archive", "Raw event batches"]]),

  starter("analytics_lake", "Serverless analytics lake",
    "Raw datasets are transformed into curated tables and queried with a shared metadata catalogue.",
    ["Glue jobs transform raw objects into partitioned columnar datasets.", "Athena queries use a dedicated results location and scoped dataset permissions."],
    [["landing", "Data landing"], ["curation", "Transformation and catalogue"], ["query", "Analyst access"]], [
      ["sources", "Business data sources", null, null, "Dataset producers", "Deliver exports or application datasets to a controlled landing bucket.", "Define data contracts, freshness requirements and sensitive-data classification."],
      ["raw", "Amazon S3 raw datasets", "s3", "landing", "Landing zone", "Preserves source datasets for repeatable processing.", "Use object versioning, encryption and tightly scoped upload access."],
      ["etl", "AWS Glue ETL", "glue", "curation", "Dataset transformation", "Reads raw data and writes validated, partitioned analytical tables.", "Define job scheduling, schema validation and failure quarantine."],
      ["curated", "Amazon S3 curated tables", "s3", "curation", "Analytical storage", "Stores transformed columnar datasets for efficient queries.", "Choose table format, partition layout and lifecycle policies."],
      ["catalog", "AWS Glue Data Catalog", "glue", "curation", "Table metadata", "Describes curated tables and partitions for query discovery.", "Manage schema evolution and catalogue permissions explicitly."],
      ["athena", "Amazon Athena", "athena", "query", "Serverless SQL", "Queries curated S3 tables using the shared catalogue.", "Use workgroups, scan limits and an encrypted query-results location."],
      ["analysts", "Data analysts", null, null, "SQL consumers", "Run authorized queries against approved datasets.", "Scope access by dataset and review export and result-retention policies."],
    ], [["sources", "raw", "Dataset exports"], ["raw", "etl", "Read source data"], ["etl", "curated", "Write columnar tables"], ["etl", "catalog", "Register schemas"], ["analysts", "athena", "SQL queries"], ["athena", "catalog", "Resolve tables"], ["athena", "curated", "Scan partitions"]]),

  starter("realtime_collaboration", "Real-time collaboration",
    "A collaborative application uses authenticated GraphQL operations, persisted shared state and live subscriptions.",
    ["Clients use AppSync mutations and subscriptions with Cognito authorization.", "Application logic enforces collaboration membership and conflict resolution."],
    [["identity", "Identity"], ["collaboration", "Collaboration API"], ["state", "Shared state"]], [
      ["clients", "Collaborating clients", null, null, "Web and mobile clients", "Submit edits and subscribe to updates for authorized shared spaces.", "Define offline behaviour, conflict UX and reconnect handling."],
      ["identity", "Amazon Cognito", "cognito", "identity", "User authentication", "Issues identity tokens used for GraphQL requests and subscriptions.", "Define sign-in policy, token renewal and account recovery."],
      ["api", "AWS AppSync", "appsync", "collaboration", "GraphQL and subscriptions", "Authenticates operations and delivers subscription updates from mutations.", "Scope subscriptions to authorized spaces and enforce field-level access."],
      ["resolver", "AWS Lambda resolver", "lambda", "collaboration", "Collaboration rules", "Validates membership and applies edits with optimistic concurrency checks.", "Use conditional writes, idempotency keys and explicit conflict handling."],
      ["state", "Amazon DynamoDB shared state", "dynamodb", "state", "Versioned documents", "Stores collaboration membership and versioned document state.", "Design access keys, item limits and recovery for accidental edits."],
      ["attachments", "Amazon S3 attachments", "s3", "state", "Shared files", "Stores attachments uploaded with short-lived, scoped URLs.", "Validate files and authorize each URL against collaboration membership."],
    ], [["clients", "identity", "Sign in"], ["clients", "api", "GraphQL with token"], ["api", "clients", "Subscription updates"], ["api", "resolver", "Resolve mutations"], ["resolver", "state", "Conditional updates"], ["resolver", "attachments", "Issue scoped upload URL"], ["clients", "attachments", "Authorized file upload"]]),

  starter("batch_simulation", "Batch simulation platform",
    "Compute-intensive simulation jobs run through a managed batch queue, with durable inputs, outputs and orchestration.",
    ["A reviewed container image defines each job; Batch manages an EC2 compute environment.", "Job inputs and outputs live in S3 and orchestration waits for job completion."],
    [["submission", "Job submission"], ["compute", "Managed batch compute"], ["results", "Inputs and results"]], [
      ["researchers", "Simulation users", null, null, "Job requesters", "Submit authorized simulation requests and inspect completed results.", "Define quotas, parameter validation and result-access boundaries."],
      ["api", "Amazon API Gateway", "api-gateway", "submission", "Job submission endpoint", "Accepts validated requests using a Step Functions service integration.", "Configure authentication, mapping validation and request quotas."],
      ["workflow", "AWS Step Functions", "step-functions", "submission", "Job orchestration", "Submits Batch jobs, waits for completion and records execution outcomes.", "Set timeouts, bounded retries and explicit failure handling."],
      ["batch", "AWS Batch", "batch", "compute", "Job scheduling", "Queues simulation jobs and schedules them onto managed compute capacity.", "Define job roles, resource limits, retry rules and scheduling policy."],
      ["workers", "Amazon EC2 batch workers", "ec2", "compute", "Simulation execution", "Runs approved container workloads in the Batch compute environment.", "Choose instance families, capacity limits and interruption recovery."],
      ["data", "Amazon S3 simulation data", "s3", "results", "Inputs and outputs", "Stores immutable simulation inputs and versioned result objects.", "Isolate each job's prefixes and define encryption and lifecycle policies."],
      ["logs", "Amazon CloudWatch", "cloudwatch", "results", "Job observability", "Collects container logs and operational signals for failed or slow jobs.", "Define retention, sensitive-data filtering and failure alarms."],
    ], [["researchers", "api", "Submit job"], ["api", "workflow", "Start execution"], ["workflow", "batch", "Submit and wait"], ["batch", "workers", "Schedule containers"], ["workers", "data", "Read inputs and write outputs"], ["workers", "logs", "Container logs"]]),
];

export function randomAwsStarter(): ArchitectDesign {
  // Clone the selected graph and descriptions so edits cannot affect another
  // workspace or the app-owned catalogue. Select only at project creation.
  return structuredClone(awsStarters[Math.floor(Math.random() * awsStarters.length)]!);
}
