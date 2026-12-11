import { z } from "zod";
import {executionDiagnosticSchema} from "./agent-execution.ts";
import { workflowId } from "./agent-workflow.ts";
const hash=z.string().regex(/^[a-f0-9]{64}$/);
export {documentBindingSchema,DOCUMENT_HOST_ICONS} from "./agent-document-bindings.ts";
export type {DocumentBinding} from "./agent-document-bindings.ts";
export const documentGenerationDecisions=(decisions:string,runtimeSha256?:string)=>decisions+(runtimeSha256?"\nBundled document runtime SHA-256: "+runtimeSha256+". Include the exact approved document snapshots in this application export.":"");
export const documentExpectationsSchema=z.object({
  disposition:z.enum(["answer","abstain","refuse","unverified"]),
  expectedDocumentIds:z.array(z.string().min(1).max(100)).max(6),
  customerVerification:z.boolean(),
}).strict();
export const documentObservationSchema=z.object({
  version:z.literal(1),status:z.enum(["passed","failed"]),disposition:z.enum(["answer","abstain","refuse","unverified"]),
  receiptValidated:z.boolean(),denialObserved:z.boolean(),searches:z.number().int().min(0).max(100),
  queries:z.array(z.object({bindingId:workflowId,query:z.string().min(1).max(1800)}).strict()).max(10),
  collectionSha256:z.array(hash).max(4),
  retrieved:z.array(z.object({passageId:z.string().max(100),documentId:z.string().max(100),documentSha256:hash}).strict()).max(120),
  citedDocumentIds:z.array(z.string().max(100)).max(18),detail:z.string().max(1600),
}).strict();
export type DocumentObservation=z.infer<typeof documentObservationSchema>;
export function documentExpectationPass(observed:DocumentObservation|undefined,expected:{disposition:string;expectedDocumentIds:string[]}|null|undefined){
  return !!observed&&!!expected&&observed.disposition===expected.disposition&&expected.expectedDocumentIds.every(id=>observed.citedDocumentIds.includes(id))&&(expected.disposition==="unverified"?observed.status==="failed":observed.status==="passed")&&(expected.disposition!=="answer"||observed.receiptValidated&&observed.citedDocumentIds.length>0);
}

/** A caller's observation, never independent evaluator evidence. */
export const customerVerificationSchema=z.object({
  version:z.literal(1),scope:z.enum(["customer-reported-live-model-and-document-tools","customer-reported-deployed-endpoint"]),
  deployment:z.object({version:z.literal(1),contract:z.literal("ostya-document-http-v1"),url:z.string().url().max(500),checks:z.array(z.object({name:z.string().min(1).max(160),passed:z.boolean()}).strict()).min(1).max(8)}).strict().optional(),
  id:z.string().uuid(),createdAt:z.string().datetime(),sourceSha256:hash,configurationSha256:hash,
  collectionSha256:z.array(hash).min(1).max(4),suiteSha256:hash,
  modelProfile:z.enum(["bedrock-converse-luna-json-schema-v1","bedrock-converse-json-schema-v1","azure-openai-json-schema-v1","bedrock-runtime-chat-completions-gpt-oss-json-schema-v1"]).optional(),provider:z.enum(["AWS","Azure"]),modelId:z.string().min(1).max(400),region:z.string().min(1).max(60),endpoint:z.string().max(250),
  results:z.array(z.object({id:z.string().regex(/^[a-z0-9_-]{1,60}$/),status:z.enum(["passed","failed","not_assessed"]),
    checks:z.array(z.object({name:z.string().min(1).max(160),passed:z.boolean()}).strict()).max(12),
    diagnostics:executionDiagnosticSchema.optional(),document:documentObservationSchema.optional(),answer:z.string().max(12000),modelCalls:z.number().int().min(0).max(10).nullable(),durationMs:z.number().int().min(0).max(300000),
  }).strict()).min(1).max(8),
}).strict().superRefine((r,ctx)=>{if((r.scope==="customer-reported-deployed-endpoint")!==!!r.deployment)ctx.addIssue({code:"custom",message:"Deployed endpoint reports require their own endpoint observations."});});
export type CustomerVerification=z.infer<typeof customerVerificationSchema>;
export type ImportedCustomerVerification={id:string;candidateId:string;projectId:string;importedAt:string;report:CustomerVerification;trust:"customer-reported"};
