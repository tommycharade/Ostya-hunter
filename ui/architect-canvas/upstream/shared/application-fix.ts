import { z } from "zod";
import {AGENT_PROTOCOL_SHA256} from "./agent-protocol-identity.ts";
import { workflowId } from "./agent-workflow.ts";
import { documentGenerationDecisions } from "./agent-documents.ts";
import type { AgentBrief } from "./agent.ts";
import type { AgentApplicationOutput, AgentEvaluationReport, EvaluationCase } from "./agent-application.ts";
const hash=z.string().regex(/^[a-f0-9]{64}$/);
export const applicationFixRequestSchema=z.object({
  version:z.literal(1),evaluationId:z.string().uuid(),candidateId:z.string().uuid(),
  evidenceKind:z.enum(["independent-offline","customer-reported"]).optional(),
  sourceSha256:hash,suiteSha256:hash,
  selection:z.object({kind:z.enum(["node","edge","runtime"]),id:workflowId}).strict(),
  caseIds:z.array(z.string().regex(/^(?:controller-[a-z0-9_-]+|scenario-\d+)$/)).min(1).max(64),
  instructions:z.string().trim().min(1).max(6000),
  discussion:z.array(z.object({messageId:z.string().min(1).max(100),role:z.enum(["user","assistant"]),text:z.string().min(1).max(6000)}).strict()).max(4),
}).strict().superRefine((value,ctx)=>{
  if(new Set(value.caseIds).size!==value.caseIds.length)ctx.addIssue({code:"custom",message:"A fix cannot repeat case IDs."});
  if(value.discussion.reduce((sum,m)=>sum+m.text.length,0)>12000)ctx.addIssue({code:"custom",message:"Keep the selected chat guidance within 12,000 characters."});
});
export type ApplicationFixRequest=z.infer<typeof applicationFixRequestSchema>;
export type ApplicationFixLineage={
  request:ApplicationFixRequest;requestSha256:string;baseRevisionId:string;baseRevisionSha256:string;
  baseBriefSha256:string;baselineAttemptNumber:number;baselineCases:EvaluationCase[];briefUnchanged:boolean;
  baselineHarnessSha256:string;baselineImage:string;
  customerReported?:{verificationId:string;reportId:string;scope:string};
};
export type ApplicationFixAuthoring={lineage:ApplicationFixLineage;previous:AgentApplicationOutput;measuredFailures:string[]};
export type EvaluationFixBaseline={evaluationId:string;candidateId:string;sourceSha256:string;suiteSha256:string;comparable:boolean};
export const APPLICATION_GENERATION_DECISIONS="Model protocol SHA-256: "+AGENT_PROTOCOL_SHA256+". Author a Node.js agent application for this exact reviewed behaviour and cloud revision. Preserve its tools and approval boundaries. Generated agent and tool code executes in isolated QuickJS WebAssembly guests with bounded JSON broker calls; no Node environment, filesystem, network or cloud identity is exposed to generated code. External integrations without a trusted connector remain unimplemented. No deployment or live model/tool evaluation is approved.";
export const applicationFixDecisions=(digest:string,runtimeSha256?:string)=>documentGenerationDecisions(APPLICATION_GENERATION_DECISIONS+"\nCreate a new application version from the explicitly reviewed fix request SHA-256: "+digest+". Preserve the original source, reviewed suite and evaluation evidence. Evaluation requires a separate reviewed execution request.",runtimeSha256);

/** Associates failures with actual recorded visits, never expected paths or prose. */
export function failedCasesForSelection(brief:AgentBrief,report:AgentEvaluationReport,selection:ApplicationFixRequest["selection"]){
  if(brief.version!==2)return [];
  const graph=brief.workflowGraph;
  if(selection.kind==="node"?!graph.nodes.some(n=>n.id===selection.id):!graph.edges.some(e=>e.id===selection.id))return [];
  return report.results.filter(row=>{
    if(row.status!=="failed"&&!report.graphCompliance?.checks.some(c=>c.caseId===row.id&&c.status==="failed"))return false;
    let previous:string|null=null;
    for(const event of row.workflowTrace||[]){
      if(event.type!=="node")continue;
      if(selection.kind==="node"&&event.nodeId===selection.id)return true;
      if(selection.kind==="edge"&&graph.edges.some(e=>e.id===selection.id&&e.id===event.edgeId&&e.from===previous&&e.to===event.nodeId))return true;
      previous=event.nodeId;
    }return false;
  });
}
export function fixBaseline(lineage:ApplicationFixLineage|undefined,suiteSha256:string,harnessSha256:string,image:string):EvaluationFixBaseline|undefined{
  if(!lineage)return undefined;
  const r=lineage.request;
  return {evaluationId:r.evaluationId,candidateId:r.candidateId,sourceSha256:r.sourceSha256,suiteSha256:r.suiteSha256,comparable:!lineage.customerReported&&lineage.briefUnchanged&&r.suiteSha256===suiteSha256&&lineage.baselineHarnessSha256===harnessSha256&&lineage.baselineImage===image};
}
