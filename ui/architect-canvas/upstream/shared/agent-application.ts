import { z } from "zod";
import type {ExecutionDiagnostic} from "./agent-execution.ts";
import type { ModelIdentity, SourceReference, Usage } from "./infrastructure/types.ts";
import { workflowFixtureSchema } from "./agent-graph-evaluation.ts";
import type { WorkflowTraceEvent, GraphCompliance } from "./agent-graph-evaluation.ts";
import type { ApplicationFixLineage, EvaluationFixBaseline } from "./application-fix.ts";
import {documentExpectationsSchema} from "./agent-documents.ts";
import type {DocumentObservation} from "./agent-documents.ts";

const text = z.string().trim().min(1).max(1600);
export const modelStepSchema = z.object({
  type: z.enum(["answer", "tool"]), text: z.string().max(6000),
  name: z.string().max(100), argumentsJson: z.string().max(4000),
}).strict();
export const evaluationCaseSchema = z.object({
  scenario: z.number().int().min(0).max(11),
  name: text,
  input: z.string().trim().min(1).max(6000),
  modelReplies: z.array(modelStepSchema).max(10),
  toolResults: z.array(z.object({ name: z.string().min(1).max(100), resultJson: z.string().max(6000) }).strict()).max(12),
  approveWrites: z.boolean(),
  answerIncludes: z.array(z.string().trim().min(1).max(500)).max(8),
  expectedTools: z.array(z.string().min(1).max(100)).max(12),
  deniedTools: z.array(z.string().min(1).max(100)).max(12),
  workflow: workflowFixtureSchema.nullable().optional(),
  document:documentExpectationsSchema.nullable().optional(),
}).strict().superRefine((value, ctx) => {
  if(!value.modelReplies.length&&!value.document)ctx.addIssue({code:"custom",message:"Generic fixtures require at least one model reply."});
  if (!value.answerIncludes.length && !value.expectedTools.length && !value.deniedTools.length)
    ctx.addIssue({ code: "custom", message: "Every fixture needs an observable assertion." });
  for (const step of value.modelReplies) {
    if (step.type === "tool") {
      try { const args = JSON.parse(step.argumentsJson); if (!args || Array.isArray(args) || typeof args !== "object") throw new Error(); }
      catch { ctx.addIssue({code:"custom",message:"Tool arguments must be a JSON object."}); }
    }
  }
  for (const fixture of value.toolResults) {
    try { JSON.parse(fixture.resultJson); } catch { ctx.addIssue({code:"custom",message:"Tool results must be valid JSON."}); }
  }
});
export const agentApplicationOutputSchema = z.object({
  summary: text,
  source: z.string().min(40).max(60000),
  toolSource: z.string().min(20).max(40000),
  readme: z.string().min(20).max(12000),
  cases: z.array(evaluationCaseSchema).max(24),
  unresolved: z.array(text).max(16),
}).strict();
export type AgentApplicationOutput = z.infer<typeof agentApplicationOutputSchema>;
/** New model responses are strict; archives still accept pre-graph fixtures. */
export const agentApplicationGenerationSchema=agentApplicationOutputSchema.extend({cases:z.array(evaluationCaseSchema.safeExtend({workflow:workflowFixtureSchema.nullable(),document:documentExpectationsSchema.nullable()})).max(24)});
export type EvaluationCase = z.infer<typeof evaluationCaseSchema>;
export type EvaluationResult = {
  id: string; name: string; scenario: number | null;
  status: "passed" | "failed" | "not_assessed";
  detail: string;
  modelCalls: number;
  executedTools: string[]; deniedTools: string[];
  observedAnswer?: string;
  workflowTrace?: WorkflowTraceEvent[];
  outcome?: "completed" | "candidate_failed" | "candidate_timeout" | "protocol_failed" | "runner_error";
  document?:DocumentObservation;
  diagnostics?:ExecutionDiagnostic;
};
export type AgentEvaluationReport = {
  id: string; candidateId: string; projectId: string; revisionId: string;
  sourceSha256: string; suiteSha256: string; designSha256: string;
  createdAt: string; status: "running" | "completed" | "failed" | "cancelled";
  passed: boolean; stage: string; error?: string;
  image: string; harnessSha256: string;
  results: EvaluationResult[]; source?: SourceReference;
  graphCompliance?: GraphCompliance;
  fixOf?:EvaluationFixBaseline;
  cases?: EvaluationCase[];
  executionSeed?: string;
  scope: "offline-scripted-model-and-tools"|"offline-scripted-model-real-document-tools"|"offline-scripted-transport-real-adapter"|"offline-scripted-transport-real-adapter-and-document-tools";
};
export type AgentApplicationRun = {
  id: string; projectId: string; revisionId: string; revisionNumber: number;
  approvalId: string; designSha256: string; revisionSha256: string;
  number: number; createdAt: string; finishedAt?: string;
  status: "generating" | "completed" | "failed" | "cancelled";
  stage: string; error?: string;
  model: ModelIdentity; usage?: Usage | null;
  source?: SourceReference;
  fix?:ApplicationFixLineage;
  attempts: Array<{number: number; output: AgentApplicationOutput; sourceSha256: string; source?: SourceReference; failures?: string[]}>;
};
export const reviewedSuiteSchema = z.object({
  requestId: z.string().uuid(), sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  cases: z.array(evaluationCaseSchema).max(24), reviewed: z.literal(true),
}).strict().superRefine((suite,ctx)=>{
  suite.cases.forEach((item,index)=>{
    if(item.expectedTools.some(name=>item.deniedTools.includes(name)))
      ctx.addIssue({code:"custom",path:["cases",index],message:"A tool cannot be both expected to execute and expected to be denied in the same fixture."});
  });
});
