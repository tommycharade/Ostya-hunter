import { z } from "zod";
import type { ProfileReview } from "./profile-review.ts";
import {reviewFingerprint} from "./profile-review.ts";
import type {ArchitecturalProfile} from "./architectural-profiles.ts";
import type { CostEstimate, CostAssumptions } from "./cost-estimate.ts";
import { calculateCost } from "./cost-estimate.ts";
import { workloadFields } from "./cost-workload.ts";
import type { WorkloadKey, UsageFormula } from "./cost-workload.ts";
import {costChatPrompt} from "./cost-chat.ts";
import type {ModelIdentity} from "./infrastructure/types.ts";

export const QUALITY_VERSION = "ostya-design-quality-v11";
export const qualityBindingText=(snapshot:unknown,profile:ArchitecturalProfile|null,mode:QualityMode)=>reviewFingerprint({snapshot,mode,contract:QUALITY_VERSION},profile as ArchitecturalProfile);
export const qualityFindingSchema = z.object({
  id: z.string().max(160), label: z.string().max(300),
  status: z.enum(["met", "gap", "conflict", "unreviewed", "platform"]),
  explanation: z.string().max(2400), nextStep: z.string().max(1800),
  evidence: z.array(z.object({sourceId:z.string().max(160),quote:z.string().max(1200)}).strict()).max(8),
  action: z.enum(["chat", "refresh", "profile", "none"]),
}).strict();
export type QualityFinding = z.infer<typeof qualityFindingSchema>;
export type QualityMetric = {state:"ready"|"reviewing"|"unavailable"|"not-applicable";percentage:number|null;completed:number;total:number;items:QualityFinding[];message?:string};
export type QualityMode = "terraform"|"cloudformation";
export type DesignQualityReport = {
  version:typeof QUALITY_VERSION;id:string;projectId:string;revisionId:string;revisionNumber:number;provider:"AWS"|"Azure";
  inputSha256:string;profileSha256:string;mode:QualityMode;createdAt:string;
  profileReview:ProfileReview|null;principles:QualityMetric;code:QualityMetric;cost:QualityMetric;
  estimate:CostEstimate|null;model:string|null;modelIdentity?:ModelIdentity;costInputSha256?:string;narrativeInputSha256?:string;reusedFromReportId?:string;error?:string;evidenceRepair?:{criterionIds:string[];model?:ModelIdentity};
};
export function qualityMetric(items:QualityFinding[], state:QualityMetric["state"]="ready", message?:string):QualityMetric {
  const completed=items.filter(i=>i.status === "met").length;
  return {state,completed,total:items.length,percentage:state === "ready" && items.length ? Math.floor(100*completed/items.length) : null,items,...(message?{message}:{})};
}
export function principleQuality(review:ProfileReview|null):QualityMetric {
  return review ? qualityMetric(review.items.map(i=>({id:i.id,label:i.principle,status:i.status,explanation:i.explanation,nextStep:i.nextStep,evidence:i.evidence,action:i.status === "met" ? "none" : i.status === "unreviewed" ? "none" : "chat"})),review.items.some(i=>i.status === "unreviewed")?"unavailable":"ready") : qualityMetric([],"not-applicable","No profile selected");
}
// These are the actual inputs used by workloadUsage, including its fixed
// conversion assumptions. A derived number is not evidence for its inputs.
const api:WorkloadKey[]=["requestsPerDay","daysPerMonth","apiCallsPerRequest","users","activeUserPercent","browsingCallsPerUserPerDay"];
const worker:WorkloadKey[]=["requestsPerDay","daysPerMonth","notificationsPerRequest"];
export const formulaInputs:Record<UsageFormula,WorkloadKey[]>={
  monthly_users:["users"],api_calls:api,worker_calls:worker,
  api_compute:[...api,"apiDurationMs","apiMemoryGb"],flex_api_compute:[...api,"apiDurationMs","apiMemoryGb"],
  worker_compute:[...worker,"workerDurationMs","workerMemoryGb"],flex_worker_compute:[...worker,"workerDurationMs","workerMemoryGb"],
  table_reads:[...api,"readsPerApiCall"],reads:[...api,"readsPerApiCall","recordKb"],
  table_writes:["requestsPerDay","daysPerMonth","writesPerRequest"],writes:["requestsPerDay","daysPerMonth","writesPerRequest","recordKb"],
  records_gb:["requestsPerDay","daysPerMonth","writesPerRequest","recordKb","retentionMonths"],
  cosmos_ru:[...api,"readsPerApiCall","writesPerRequest","readRu","writeRu"],
  queue_operations:[...worker,"queueOperationsPerNotification"],logs_gb:[...new Set([...api,...worker]),"logKbPerInvocation"],
};
export function costQuality(estimate:CostEstimate|null, assumptions:CostAssumptions):QualityMetric {
  if(!estimate)return qualityMetric([],"unavailable","Cost assessment is unavailable. Refresh prices to retry.");
  const totals=calculateCost(estimate,assumptions),items:QualityFinding[]=[];
  const add=(id:string,label:string,met:boolean,explanation:string,nextStep:string,action:QualityFinding["action"]="chat")=>items.push({id,label,status:met?"met":"gap",explanation,nextStep:met?"":nextStep,evidence:[],action:met?"none":action});
  let outage=false;
  for(const line of totals.lines){
    if(["external","shared"].includes(line.status))continue;
    const unavailable=["source-unavailable","catalogue-limit","catalogue-mismatch"].includes(line.reasonCode||"") && line.monthly === null;
    outage ||= unavailable;
    const covered=line.monthly!==null&&!totals.gaps.some(g=>g.nodeId===line.nodeId);
    add(`coverage:${line.nodeId}`,`${line.label}: pricing coverage`,covered,
      line.manual||line.confirmedCost?.mode==="monthly-allowance"?"User-supplied monthly allowance; not an official quote.":line.reason||line.basis,
      line.coverageGaps?.join(" ")||line.reason||"Confirm the service configuration and remaining billable dimensions.",unavailable?"refresh":"chat");
    if(line.manual||line.confirmedCost?.monthlyAmount!=null||line.status==="no-charge")continue;
    for(const meter of line.meters){
      const applied=line.appliedMeters.find(m=>m.id===meter.id)!;
      const key=`${line.nodeId}:${meter.id}`;
      const confirmation=estimate.usageConfirmations?.find(c=>c.key===key && c.value===applied.quantity);
      if(applied.source==="override"||confirmation){add(`quantity:${key}`,`${line.label}: ${meter.label}`,true,"Explicit usage quantity supplied or confirmed by you.","");continue;}
      if(meter.usageFormula && applied.source==="workload"){
        const required=formulaInputs[meter.usageFormula];
        for(const field of required){
          const id=`workload:${field}`;if(items.some(i=>i.id===id))continue;
          const value=totals.workload.values[field];
          const confirmed=Object.hasOwn(assumptions.workload||{},field)||estimate.workload?.facts[field as "users"|"requestsPerDay"]?.value===value||estimate.usageConfirmations?.some(c=>c.key===id&&c.value===value);
          add(id,workloadFields[field].label,!!confirmed,confirmed?"Explicit planning input from your chat or edited assumptions.":"This calculation currently uses an unconfirmed modelling assumption.",`Provide or explicitly confirm ${workloadFields[field].label.toLowerCase()} for cost planning. Current value: ${value ?? "not supplied"}.`);
        }
      }else add(`quantity:${key}`,`${line.label}: ${meter.label}`,false,"Generic quantity, not confirmed workload evidence.",`Provide or explicitly confirm the monthly quantity for ${meter.label} (${meter.unit}). Current default: ${applied.quantity}.`);
    }
  }
  for(const c of estimate.enterpriseCosts||[])items.push({id:"enterprise-cost:"+c.id,label:c.name+": workload-attributable charges",status:c.state==="documented"?"met":"gap",explanation:c.reason,nextStep:c.state==="documented"?"":"Document the workload-attributable charges or an explicit no-incremental-charge planning decision in the saved design, then record it in Shared capabilities.",evidence:[],action:c.state==="documented"?"none":"chat"});
  return qualityMetric(items,outage?"unavailable":"ready",outage?"Official pricing needs attention. Refresh prices; design details cannot resolve a pricing-service failure.":undefined);
}
export function qualityChatPrompt(metric:"principles"|"code"|"cost",finding:QualityFinding,report:Pick<DesignQualityReport,"revisionNumber"|"mode"> & {provider?:"AWS"|"Azure"}){
  if(metric==="cost"&&finding.id.startsWith("coverage:")&&report.provider)return costChatPrompt({provider:report.provider,revisionNumber:report.revisionNumber},{label:finding.label.replace(/: pricing coverage$/,""),reason:finding.nextStep||finding.explanation});
  return `Help me improve ${metric === "principles"?"Principles":metric === "code"?(report.mode === "terraform"?"Terraform details":"CloudFormation details"):"Cost details"} for design v${report.revisionNumber}: ${finding.label}.\n\nMissing detail: ${finding.nextStep||finding.explanation}\n\nAsk specific unanswered questions before changing the design. This first request is clarification only; do not return a changed design. After I answer, save only the confirmed details in a new revision. Preserve the cloud, selected profile, existing connections and external dependencies. Do not invent inputs, waive other gaps, approve or generate infrastructure, or deploy anything.${metric === "cost"?`\nIf confirming a numeric planning input, ask me to say: For cost planning, confirm ${finding.label} = <number>. A confirmation is a planning assumption, not measured usage.`:""}`;
}
