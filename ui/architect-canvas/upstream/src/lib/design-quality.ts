import {admitQuality,qualityDelay as delay} from "./quality-admission";
import type {QualityAdmissionWaiting} from "../../shared/quality-admission";
import {useCallback,useContext,useEffect,useMemo,useState,useSyncExternalStore} from "react";
import {cloudMode,currentIdentity} from "./cloud-client";
import {infrastructureApi} from "./infrastructure-api";
import {snapshotFor} from "./architecture-agent";
import type {Project,Revision} from "./demo";
import type {ArchitecturalProfile} from "../../shared/architectural-profiles";
import {qualityBindingText,QUALITY_VERSION} from "../../shared/design-quality";
import type {DesignQualityReport} from "../../shared/design-quality";
import {useCostEstimate} from "./use-cost-estimate";

import {QualityContext} from "./design-quality-context";
type Entry={report:DesignQualityReport|null;state:"idle"|"waiting"|"reviewing"|"ready"|"failed"|"paused"|"stopped";error:string;runId?:string};
type Record={value:Entry;listeners:Set<()=>void>;abort?:AbortController;cleanup?:ReturnType<typeof setTimeout>};
const records=new Map<string,Record>();
const empty:Entry={report:null,state:"idle",error:""};
function record(key:string){let r=records.get(key);if(!r){r={value:empty,listeners:new Set()};records.set(key,r);for(const [k,v] of records)if(records.size>16&&k!==key&&!v.listeners.size){v.abort?.abort();records.delete(k);}}return r;}
function update(r:Record,value:Partial<Entry>){r.value={...r.value,...value};for(const fn of r.listeners)fn();}
const hash=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text)))).map(b=>b.toString(16).padStart(2,"0")).join("");
export function useDesignQuality(project:Project,revision:Revision,explicitProfile?:ArchitecturalProfile|null,disabled=false){
  const context=useContext(QualityContext),profile=explicitProfile===undefined?context?.profile||null:explicitProfile;
  const mode=project.provider==="Azure"?"terraform":context?.mode||"terraform";
  const snapshot=snapshotFor(project,revision),binding=qualityBindingText(snapshot,profile,mode);
  const owner=cloudMode?currentIdentity()?.owner||"signed-out":"local";
  const key=owner+":"+binding,r=record(key);
  const [nonce,setNonce]=useState(0);
  const eligible=project.kind!=="agent"&&!!revision.architecture.design&&!revision.architecture.design.agent&&!disabled;
  const pending=!!context?.pending;
  const messages=useMemo(()=>{const boundary=project.messages.findIndex(m=>m.role==="assistant"&&m.revision===revision.number);return boundary<0?[]:project.messages.slice(0,boundary+1).map(m=>({id:m.id,role:m.role,text:m.text,...(m.revision?{revision:m.revision}:{})}));},[project.messages,revision.number]);
  const subscribe=useCallback((fn:()=>void)=>{clearTimeout(r.cleanup);r.listeners.add(fn);return()=>{r.listeners.delete(fn);if(!r.listeners.size)r.cleanup=setTimeout(()=>{if(r.listeners.size)return;if(r.value.state==="reviewing"||r.value.state==="waiting"||r.value.state==="idle"){r.abort?.abort();r.abort=undefined;if(!cloudMode&&r.value.runId)void infrastructureApi(`/api/projects/${project.id}/design-quality/${r.value.runId}/cancel`,{}).catch(()=>{});update(r,{state:"paused",error:"Assessment paused for your request."});}},300);};},[r,project.id]);
  const state=useSyncExternalStore(subscribe,()=>r.value);
  const pricing=useCostEstimate(project,revision,disabled);
  useEffect(()=>{
    if(!eligible||pending||r.abort||r.value.state==="ready"||r.value.state==="failed"||r.value.state==="stopped")return;
    const retryPaused=r.value.state==="paused";
    const abort=new AbortController();r.abort=abort;
    const path=`/api/projects/${project.id}/design-quality`;
    void (async()=>{
      try{
        await delay(800,abort.signal);update(r,{state:"reviewing",error:""});
        const expected=await hash(binding);
        type View={id:string;status:string;report?:DesignQualityReport;error?:string};
        let run=await admitQuality<View>(()=>infrastructureApi<View|QualityAdmissionWaiting>(path,cloudMode?{revisionId:revision.id,mode,expectedInputSha256:expected,...(nonce||retryPaused?{refresh:true}:{})}:{snapshot,profile,mode,messages,assumptions:project.costAssumptions?.[revision.id],...(nonce||retryPaused?{refresh:true}:{})},abort.signal),expected,abort.signal,()=>update(r,{state:"waiting",error:""}));
        if(abort.signal.aborted||r.abort!==abort)return;
        update(r,{state:"reviewing",runId:run.id});
        const accept=(report:DesignQualityReport|undefined)=>{if(!report||abort.signal.aborted||r.abort!==abort)return;if(report.version!==QUALITY_VERSION||report.inputSha256!==expected||report.projectId!==project.id||report.revisionId!==revision.id||report.mode!==mode)throw new Error("The assessment does not match this saved design and profile. Refresh the assessment.");update(r,{report});};
        accept(run.report);
        while(["queued","running"].includes(run.status)){await delay(1500,abort.signal);run=await infrastructureApi<View>(`${path}/${run.id}`,undefined,abort.signal);accept(run.report);}
        if(abort.signal.aborted||r.abort!==abort)return;
        if(run.status==="cancelled"){if(r.abort===abort)r.abort=undefined;update(r,{state:"paused",error:"Assessment paused for your request."});return;}
        if(run.status!=="completed"||!run.report)throw new Error(run.error||"Assessment did not complete. Retry the assessment.");
        const report=run.report;
        if(report.version!==QUALITY_VERSION||report.inputSha256!==expected||report.projectId!==project.id||report.revisionId!==revision.id||report.mode!==mode)throw new Error("The assessment does not match this saved design and profile. Refresh the assessment.");
        update(r,{state:"ready",report,error:""});
      }catch(e){if(!abort.signal.aborted&&r.abort===abort)update(r,{state:"failed",error:(e as Error).message});}
      finally{if(r.abort===abort)r.abort=undefined;}
    })();
    return()=>{};
    // Binding freezes the actual snapshot/profile. Unrelated message changes
    // must not resubmit the same immutable revision or duplicate an assessment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[key,eligible,pending,nonce,state.state]);
  // Detach browser polling; hosted read-only work can finish and settle measured
  // usage. Only an explicit Stop (or server foreground preemption) cancels it.
  useEffect(()=>{if(pending&&r.abort){r.abort.abort();r.abort=undefined;if(!cloudMode&&state.runId)void infrastructureApi(`/api/projects/${project.id}/design-quality/${state.runId}/cancel`,{}).catch(()=>{});update(r,{state:"paused",error:"Assessment paused for your request."});}},[pending,r,project.id,state.runId]);
  const refresh=()=>{r.abort?.abort();r.abort=undefined;update(r,{...empty,report:r.value.report,state:"idle"});setNonce(n=>n+1);};
  const cancel=async()=>{r.abort?.abort();r.abort=undefined;update(r,{state:"stopped",error:"Assessment stopped. The saved design is unchanged."});if(state.runId)await infrastructureApi(`/api/projects/${project.id}/design-quality/${state.runId}/cancel`,{});};
  return {...state,cancel,eligible,mode,setMode:context?.setMode||(()=>{}),profile,...pricing,refresh,pending};
}
