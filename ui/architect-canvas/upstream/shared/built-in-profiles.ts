import type { ArchitecturalProfile } from "./architectural-profiles.ts";

export const BUILT_IN_PROFILE_IDS = {
  mvp: { AWS: "09a4bd41-9d22-4c22-9ab4-f9502cf82a01", Azure: "09a4bd41-9d22-4c22-9ab4-f9502cf82a02" },
  enterprise: { AWS: "09a4bd41-9d22-4c22-9ab4-f9502cf82a03", Azure: "09a4bd41-9d22-4c22-9ab4-f9502cf82a04" },
} as const;
export type BuiltInProfileKind = keyof typeof BUILT_IN_PROFILE_IDS;
const definitions = {
  mvp: {
    name: "MVP profile",
    description: "Deliver the smallest useful architecture with simple flows, managed services and low operating overhead. Retain essential security and recovery, and make future growth explicit.",
    principles: [
      "Focus on the core MVP user journey. Include only components needed by stated functional requirements or essential non-functional needs; explain the reason for each additional service.",
      "Start with a modular monolith or one application API and a simple frontend. Avoid microservices, Kubernetes, service meshes and elaborate event platforms unless a stated requirement justifies their operational cost.",
      "Prefer mature managed services and serverless compute when they fit the workload. Choose the simplest suitable hosting model; do not force functions onto workloads that need another runtime.",
      "Use the fewest necessary data stores, usually one managed primary database. Add caches, search engines, replicas and analytics platforms only for an explicit access pattern, performance need or functional requirement.",
      "Use direct, synchronous request flows where practical. Add queues and workers for requested background work, long-running operations or clear reliability needs; define minimal retries and failure handling when they are used.",
      "Size for the described users, traffic and budget. State editable usage assumptions, consider idle and fixed costs, and avoid speculative over-provisioning or ungrounded price promises.",
      "Start in one primary region, following the project's region and data-residency constraints. Use suitable managed-service resilience; introduce multi-region operation only when business recovery or residency requirements demand it.",
      "Keep essential security: authentication where required, application-level authorization, least-privilege identities, TLS, encryption at rest, protected data storage and managed secrets. MVP scope never waives these basics.",
      "Include useful structured logs, basic health/availability metrics and actionable failure alerts. Define recoverable backups and a practical restore approach for important persisted data, without an unnecessary operations platform.",
      "Keep delivery repeatable with a straightforward build/release path, separate production configuration, basic automated checks and a rollback approach. A design proposal does not establish deployment or passing tests.",
      "Choose well-supported, familiar building blocks and keep interfaces clear. Avoid preview features and bespoke infrastructure where a mature managed option satisfies the requirements.",
      "Explain tradeoffs, assumptions, unresolved decisions and intentionally deferred capabilities. Give concrete workload or business triggers for adding complexity later; preserve a clear incremental path to growth.",
    ],
  },
  enterprise: {
    name: "Enterprise profile",
    description: "Design mature, scalable production systems with explicit reliability targets, strong security, operational ownership and governed delivery. Scale the controls to the workload and its risks.",
    principles: [
      "State expected and peak workload, latency/availability objectives, capacity limits, recovery time/recovery point targets and residency constraints. Mark unknowns as open decisions rather than inventing guarantees.",
      "Use scalable managed building blocks, stateless application tiers where appropriate, autoscaling, admission limits and capacity planning. Identify database and downstream bottlenecks rather than assuming unlimited scale.",
      "Define clear service and data ownership boundaries. Split services when independent scaling, deployment, security or team ownership warrants it; maturity does not require an arbitrary number of microservices.",
      "Remove critical single points of failure with appropriate availability-zone or managed-service resilience. Design failure isolation, timeouts, bounded retries, backoff and circuit breaking for important dependencies.",
      "Design encrypted backups, retention, restore testing and disaster recovery against stated RTO/RPO targets. Add multi-region failover only when justified by business objectives and operational capability.",
      "Use enterprise identity, strong authentication where appropriate, least privilege, managed/workload identities, resource-level authorization and explicit tenant isolation. Define access provisioning and revocation.",
      "Encrypt sensitive data in transit and at rest. Identify key ownership, secret storage, certificate and credential rotation, and separation of duties; never place credentials in code or architectural notes.",
      "Segment trust boundaries, protect data services with private or tightly restricted access, control ingress/egress and document DNS/private connectivity. Treat external systems and their connection prerequisites explicitly.",
      "Protect exposed APIs with validation, quotas, rate limits and appropriate edge/WAF controls. Define API contracts/versioning and account for authentication versus application authorization.",
      "Use durable asynchronous processing where it benefits reliability or scale. Define idempotency, delivery semantics, bounded retries, dead-letter handling, replay authorization and dependency failure behavior.",
      "Define data classification, residency, retention, deletion and audit requirements. State indexing/partitioning and consistency choices, and protect sensitive fields in logs, events, backups and access paths.",
      "Provide centralized logs, metrics and distributed tracing where appropriate, SLO dashboards and actionable alerting. Define redaction, retention, access control, operational ownership and incident runbooks.",
      "Use versioned infrastructure, controlled configuration, tested staged releases and rollback. Include appropriate security, dependency, integration and load checks plus policy/change approvals; independent checks must establish readiness.",
      "Include ownership/cost-allocation tags, budgets, usage monitoring, right-sizing and capacity forecasts. Assess the recurring cost and operating burden of resilience and scaling choices.",
      "Document threat/failure scenarios, dependency contracts, operational responsibilities and unverified controls. Plan resilience exercises and continuous improvement; a diagram or principle review is not evidence of compliance or a working deployment.",
    ],
  },
} as const;

// App-owned definitions are virtual, not seeded into user data. New arrays on
// every lookup prevent callers from mutating a shared object or saved revision.
export function builtInProfiles(provider?: "AWS" | "Azure"): ArchitecturalProfile[] {
  return (["mvp", "enterprise"] as const).flatMap(kind => (["AWS", "Azure"] as const)
    .filter(cloud => !provider || cloud === provider)
    .map(cloud => ({ id: BUILT_IN_PROFILE_IDS[kind][cloud], name: definitions[kind].name,
      description: definitions[kind].description, provider: cloud, region: "", compute: "any" as const,
      principles: [...definitions[kind].principles], version: 1, updatedAt: "2026-11-11T00:00:00.000Z" })));
}
const reservedIds=new Set<string>(Object.values(BUILT_IN_PROFILE_IDS).flatMap(ids=>Object.values(ids)));
export const isBuiltInProfile = (id: string) => reservedIds.has(id);
export function builtInProfile(id: string | undefined | null) { return id && isBuiltInProfile(id) ? builtInProfiles().find(p => p.id === id) : undefined; }
