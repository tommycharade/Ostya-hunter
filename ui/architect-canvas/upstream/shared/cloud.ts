import { layoutProposalInputSchema } from "./diagram-layout.ts";
import type { LayoutProposalRun } from "./diagram-layout.ts";
import {enterpriseClarificationSchema} from "./enterprise-clarification.ts";
import {z as securityZ} from 'zod';
const securityClarificationSchema=securityZ.object({reportId:securityZ.string().regex(/^[a-f0-9]{64}$/),findingId:securityZ.string().min(1).max(160)}).strict();
import {accountSecuritySettingsSchema,securityScopeSchema} from './design-security.ts';
import type {AccountSecuritySettings,SecurityPolicy} from './design-security.ts';
import {agentDesignChangeSchema} from "./agent.ts";
import type {DesignQualityReport} from "./design-quality.ts";
import type { RecycleEntry } from "./recycle-bin.ts";
import type { CodeNotification } from "./code-notifications.ts";
import { portfolioFoldersSchema } from "./portfolio.ts";
import type { PortfolioFolder } from "./portfolio.ts";
import { revisionCostAssumptionsSchema } from "./cost-estimate.ts";
import { customServicesSchema } from "./custom-services.ts";
import type { CustomService } from "./custom-services.ts";
import { z } from "zod";
import { architecturalSettingsSchema } from "./architectural-profiles.ts";
import { projectKindSchema } from "./agent.ts";
import { evaluationCaseSchema } from "./agent-application.ts";
import type { AgentApplicationRun, AgentEvaluationReport } from "./agent-application.ts";
import { applicationFixRequestSchema } from "./application-fix.ts";
import type {
  ArchitecturalSettings,
  ArchitecturalProfile,
} from "./architectural-profiles.ts";
import type { Profile, Project } from "../src/lib/demo.ts";
import type {
  SourceReference,
  ModelIdentity,
  Usage,
  ApprovedDesign,
  CandidateAttempt,
  InfrastructureRun,
} from "./infrastructure/types.ts";
import type { ArchitectureRun } from "./architecture.ts";
import type { ProfileReview } from "./profile-review.ts";

// Cognito subjects are opaque identifiers; their UUID-shaped values need not
// satisfy RFC UUID version/variant bits. Resource IDs remain strict UUIDs.
export const cognitoSubjectSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
export const accountPreferencesSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    email: z.string().email(),
    compact: z.boolean(),
    notifications: z.boolean(),
  })
  .strict();
export const projectMetadataSchema = z
  .object({
    folderId: z.string().uuid().nullable().optional(),
    costAssumptions: revisionCostAssumptionsSchema.optional(),
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(100),
    description: z.string().max(4000),
    provider: z.enum(["AWS", "Azure"]),
    kind: projectKindSchema.optional(),
    architecturalProfileId: z.string().uuid().nullable().optional(),
    accountSecurityBaselineId: z.union([z.string().uuid(),z.literal('default')]).nullable().optional(),
    securityScope: securityScopeSchema.optional(),
  })
  .strict();
export const workspaceMutationSchema = z
  .object({
    accountSecurity: accountSecuritySettingsSchema.optional(),
    customServices: customServicesSchema.optional(),
    folders: portfolioFoldersSchema.optional(),
    expectedVersion: z.number().int().nonnegative(),
    profile: accountPreferencesSchema,
    settings: architecturalSettingsSchema,
    projects: z.array(projectMetadataSchema).max(100),
  })
  .strict();
export const cloudJobSchema = z
  .object({
    requestId: z.string().uuid(),
    retryRunId: z.string().uuid().optional(),
    securityClarification:securityClarificationSchema.optional(),
    enterpriseClarification:enterpriseClarificationSchema.optional(),
    agentDesignChange: agentDesignChangeSchema.optional(),
    forceQualityReview: z.boolean().optional(),
    kind: z.enum([
      "architecture",
      "layout-proposal",
      "profile-review",
      "design-quality",
      "infrastructure",
      "recheck",
      "application-generation",
      "application-evaluation",
    ]),
    layoutProposal: layoutProposalInputSchema.optional(),
    projectId: z.string().uuid(),
    revisionId: z.string().uuid(),
    text: z.string().trim().max(6000).optional(),
    selection: z
      .object({ serviceId: z.string().max(32), revisionId: z.string().uuid() })
      .strict()
      .nullable()
      .optional(),
    approvalId: z.string().uuid().optional(),
    mode: z.enum(["terraform", "cloudformation"]).optional(),
    instructions: z.string().max(8000).optional(),
    parentRunId: z.string().uuid().optional(),
    attemptNumber: z.number().int().min(1).max(2).optional(),
    sourceSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    cases: z.array(evaluationCaseSchema).max(24).optional(),
    suiteReviewed: z.literal(true).optional(),
    applicationFix:applicationFixRequestSchema.optional(),
    expectedFixSha256:z.string().regex(/^[a-f0-9]{64}$/).optional(),
    expectedDocumentRuntimeSha256:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict();
export type CloudJobInput = z.infer<typeof cloudJobSchema>;
export type Artifact = NonNullable<SourceReference["artifact"]>;
export type Workspace = {
  accountSecurity?: AccountSecuritySettings;
  recycleBin?: RecycleEntry[];
  customServices?: CustomService[];
  folders?: PortfolioFolder[];
  version: number;
  profile: Profile;
  settings: ArchitecturalSettings;
  projects: Project[];
};
export type AgentFailureReason = "budget_admission" | "model_unavailable" | "model_busy" | "model_credentials" | "model_credits" | "model_request" | "model_stream" | "model_contract" | "model_output" | "documentation_boundary" | "request_limit" | "request_timeout" | "connection";
export type CloudRun = {
  securityPolicy?: SecurityPolicy;
  modelContinuation?: { attempt: string; ref: Artifact; notBefore: number };
  modelDiagnostics?: Artifact;
  observedModelUsage?: Usage;
  evaluationCompute?: {minutes:number;day:string;month:string};
  codeNotification?: CodeNotification;
  id: string;
  owner: string;
  projectId: string;
  kind: CloudJobInput["kind"];
  architecturalProfile?: ArchitecturalProfile | null;
  profileSelectionKey?: string;
  baseRevisionId?: string;
  baseRevisionSha256?: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  createdAt: string;
  finishedAt?: string;
  stage: string;
  sequence: number;
  preview?: string;
  error?: string;
  failure?: {
    code: "invalid_model_output" | "cloud_provider_mismatch" | "agent_attempt_failed" | "aws_design_requirements";
    missingAwsRequirements?: import("./aws-design-requirements.ts").AwsRequirementKey[];
    validationCodes?: string[];
    reason?: AgentFailureReason;
  };
  cancelled?: boolean;
  input: Artifact;
  detail?: Artifact;
  result?: Artifact;
  model?: ModelIdentity;
  usage?: Usage;
  architecture?: ArchitectureRun;
  layoutProposal?: LayoutProposalRun;
  review?: ProfileReview;
  quality?: DesignQualityReport;
  qualityInputSha256?: string;
  qualityNarrativeSha256?: string;
  application?: AgentApplicationRun;
  applicationEvaluation?: AgentEvaluationReport;
  infrastructure?: InfrastructureRun;
  approval?: ApprovedDesign;
  attempts?: CandidateAttempt[];
  validation?: Artifact;
  attempt?: number;
  recheck?: boolean;
  reservation?: number;
  agentClaim?: string;
  dispatchDeadline: number;
};
export const CLOUD_MODEL = "openai/gpt-5.6-luna-20260709";
export const CLOUD_MODEL_RESPONSE_ID = "openai/gpt-5.6-luna";
export const CLOUD_PROVIDER = "azure/eu";
export const CLOUD_PROVIDER_NAME = "Azure";
export const CLOUD_IAC_REASONING_EFFORT = "medium";
/** Hosted IaC only; architecture/reviews and the isolated local CLI retain low. */
export const cloudReasoningEffort = (kind: CloudRun["kind"]) =>
  kind === "infrastructure" || kind === "recheck" ? CLOUD_IAC_REASONING_EFFORT : "low";
export const BETA_LIMITS = {
  agents: 5,
  validators: 2,
  monthlyUsd: 500,
  userDailyUsd: 5,
  maxUserActive: 1,
  reservationUsd: 2,
  evaluationBuildMinutes: 15,
  evaluationUserDailyMinutes: 150,
  evaluationMonthlyMinutes: 6000,
} as const;
