import type { ArchitectureDiagram } from "./diagrams.ts";
import type { CloudProvider } from "./cloud-provider.ts";
import type { TerraformPolicyReport } from "./terraform-policies.ts";
import type { MqConnectionRequirement } from "./mq-connections.ts";
import type { HttpApiPermission } from "./http-api-permissions.ts";
import type { FrozenServiceDefinitions } from "../service-identity.ts";
import type { Soc2IacApproval, Soc2IacReport } from "../soc2-iac.ts";

export interface Usage {
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
  cost_usd?: number;
}
export interface Check {
  failureKind?: "candidate" | "capability" | "environment";
  name: string;
  passed: boolean;
  detail: string;
}
export interface DocumentationCheck {
  claim: string;
  finding: string;
  status: "supported" | "uncertain" | "conflict";
  sources: string[];
}
export interface DocumentationReview {
  provider: "Context7";
  endpoint: string;
  checkedAt: string;
  status: "checked" | "limited" | "unavailable";
  lookups: {
    id: string;
    tool: string;
    query: string;
    libraryId: string;
    status: "complete" | "failed";
    sources: string[];
    contentSha256: string;
  }[];
  checks: DocumentationCheck[];
}
export interface ApprovedOutput {
  soc2Iac?: Soc2IacApproval;
  enterprise?: import("../enterprise.ts").EnterpriseContext;
  httpApiPermissions?: HttpApiPermission[];
  serviceDefinitions?: FrozenServiceDefinitions;
  mqConnections?: MqConnectionRequirement[];
  sourceKind?: "codex-architecture";
  summary: string;
  components: { service: string; purpose: string; rationale: string }[];
  dataFlow: string[];
  dataModel: string;
  securityAndOperations: string[];
  assumptions: string[];
  diagrams: ArchitectureDiagram[];
}
export interface SourceReference {
  repository: string;
  commit: string;
  path: string;
  artifact?: { bucket: string; key: string; versionId: string; sha256: string };
}
export interface ApprovedDesign {
  id: string;
  projectId: string;
  projectName: string;
  createdAt: string;
  approvedBy: "local-user" | "test-harness" | "authenticated-user";
  approvedBySub?: string;
  provider: CloudProvider;
  region: string;
  revisionId: string;
  revisionNumber: number;
  revisionSha256: string;
  output: ApprovedOutput;
  designSha256: string;
  designSource: SourceReference;
  decisions: string;
}
export interface AwsTarget {
  profile: string;
  account: string;
  region: string;
}
export interface ModelIdentity {
  requested: string;
  resolved: string;
  reasoningEffort: "low" | "medium";
  resolution: "explicit-cli-model-id" | "pinned-openrouter-model";
  cliVersion: string;
  catalogSha256: string;
  provider?: string;
  providerRoute?: string;
  promptSha256?: string;
  schemaSha256?: string;
}
export type InfrastructureMode = "terraform" | "cloudformation";
export interface CandidateOutput {
  summary: string;
  templateJson?: string;
  configurationJson?: string;
  mappings: {
    diagramId: string;
    nodeId: string;
    kind: "resources" | "external" | "conceptual";
    resourceIds: string[];
    explanation: string;
  }[];
  assumptions: string[];
  unresolved: string[];
  documentationChecks: DocumentationCheck[];
}
export interface CandidateAttempt {
  capabilityPreflight?: { version: string; sha256: string; ready: boolean; issues: string[] };
  number: number;
  createdAt: string;
  output: CandidateOutput;
  artifact?: string;
  artifactSha256?: string;
  candidateSource?: SourceReference;
  checks: Check[];
  documentation?: DocumentationReview;
  usage: Usage | null;
  policyReport?: TerraformPolicyReport;
  soc2IacReport?: Soc2IacReport;
  reportSource?: SourceReference;
  validationError?: string;
}
export interface InfrastructureRun {
  /** Presentation phase only; never a validation or readiness decision. */
  progress?: "reading" | "planning" | "coding" | "review";
  id: string;
  projectId: string;
  approvalId: string;
  number: number;
  mode: InfrastructureMode;
  designSha256: string;
  approvedSource: SourceReference;
  instructions: string;
  status:
    | "generating"
    | "validating"
    | "saving"
    | "ready"
    | "failed"
    | "cancelled"
    | "interrupted";
  stage: string;
  startedAt: string;
  finishedAt?: string;
  heartbeatAt?: string;
  events: { at: string; message: string }[];
  controllerPolicy: { id: string; sha256: string };
  model: ModelIdentity;
  attempts: CandidateAttempt[];
  parentRunId?: string;
  parentAttemptNumber?: number;
  recheck: boolean;
  error?: string;
  runSource?: SourceReference;
}
export interface InfrastructureStatus {
  available: boolean;
  authenticated: boolean;
  cliVersion: string;
  model: ModelIdentity | null;
  docker: boolean;
  cloudFormationTarget: boolean;
  message: string;
}
export interface InfrastructureWorkspace {
  approvals: ApprovedDesign[];
  runs: InfrastructureRun[];
  status: InfrastructureStatus;
}
