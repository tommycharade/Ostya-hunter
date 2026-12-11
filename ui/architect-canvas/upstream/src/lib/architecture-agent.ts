import {preserveEnterpriseContext} from '../../shared/enterprise';
import {assertArchitectureRetryContext,parseArchitectureRetries} from '../../shared/architecture-retry';
import type {ArchitectureRetryEntries,ArchitectureRetryEntry,ArchitectureRetryContext} from '../../shared/architecture-retry';
import {freezeSecurityPolicy,emptyAccountSecurity,baselineSelectionKey} from '../../shared/design-security';
import type {AccountSecuritySettings} from '../../shared/design-security';
import type {AgentDesignChange} from "../../shared/agent.ts";
import {snapshotForProject as snapshotFor} from "../../shared/design-snapshot.ts";
import { cloudMode, cloudFetch, loadCloud, currentIdentity } from "./cloud-client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { ArchitectureRun } from "../../shared/architecture";
import type { InfrastructureStatus } from "../../shared/infrastructure/types";
import type { Project, Revision } from "./demo";
import { latest, uid } from "./demo";
import type { ServiceContext } from "./service-details";
import { watchArchitectureRun } from "./architecture-stream";
import { emptyArchitecturalSettings, profileSelectionKey, resolveArchitecturalProfile } from "../../shared/architectural-profiles";
import type { ArchitecturalProfile, ArchitecturalSettings } from "../../shared/architectural-profiles";
import { architectureProviderConflict, serializeArchitectureHistory } from "../../shared/architecture-request";
import type { CustomService } from "../../shared/custom-services";

export {snapshotFor};
async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await (cloudMode ? cloudFetch : fetch)(path, { method: body === undefined ? "GET" : "POST", headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(cloudMode ? "The architect could not connect. Check your connection and try again." : "The local agent server is unavailable. Start the project with npm run dev, then retry.");
  }
  const data = await response.json().catch(() => ({ error: "The agent server returned an unreadable response." }));
  if (!response.ok) throw Object.assign(new Error(data.error || "The architect could not respond."), { status: response.status });
  return data as T;
}
async function validateRunBase(run: ArchitectureRun, base: ReturnType<typeof snapshotFor>) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(base, null, 2) + "\n"));
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,"0")).join("");
  if (run.baseRevisionId !== base.revision.id || run.baseRevisionSha256 !== hash)
    throw new Error("The saved response belongs to a different base revision or contents. Your current design is unchanged.");
}
export async function applyArchitectureRun(project: Project, run: ArchitectureRun, base: ReturnType<typeof snapshotFor>): Promise<Project> {
  if (run.projectId !== project.id || run.state !== "completed" || !run.output || project.messages.some(m => m.agent?.runId === run.id)) return project;
  await validateRunBase(run, base);
  return applyVerifiedArchitectureRun(project,run,base);
}
function applyVerifiedArchitectureRun(project: Project, run: ArchitectureRun, base: ReturnType<typeof snapshotFor>): Project {
  if (run.projectId !== project.id || run.state !== "completed" || !run.output) return project;
  if (project.messages.some(m => m.agent?.runId === run.id)) return project;
  if (run.profileSelectionKey !== undefined && run.profileSelectionKey !== profileSelectionKey(project)) throw new Error("The architectural profile selection changed while Codex was responding. Send the request again with the selected profile.");
  if (JSON.stringify(snapshotFor(project)) !== JSON.stringify(base)) throw new Error("The design changed while Codex was responding. Your current diagram is safe; send the request again.");
  if(run.securityPolicy&&(run.securityPolicy.selectionKey!==baselineSelectionKey(project)||JSON.stringify(run.securityPolicy.scope)!==JSON.stringify(project.securityScope||{organisation:'',account:'',environment:''})))throw new Error('The account security selection or scope changed while the architect was responding. Retry with the selected requirements.');
  const output = run.output;
  const revision: Revision | undefined = output.design ? {
    id: run.revisionId!, number: latest(project).number + 1, title: output.revisionTitle,
    createdAt: run.finishedAt!, architecture: { ...latest(project).architecture, design: output.design,
      ...(run.enterprise?{enterprise:run.enterprise}:base.revision.architecture.enterprise?{enterprise:preserveEnterpriseContext(base.revision.architecture.enterprise,output.design!)}:{}),
      ...(run.securityPolicy?{securityPolicy:run.securityPolicy}:{}),
      ...(run.designRegion ? { region: run.designRegion } : {}),
      ...(run.architecturalProfile !== undefined ? { profile: run.architecturalProfile } : {}) },
  } : undefined;
  return { ...project,
    messages: [...project.messages, { id: uid(), role: "assistant", text: output.message, points: output.points,
      revision: revision?.number, agent: { runId: run.id, model: run.model.resolved, ...(run.securityFollowUp?{securityFollowUp:run.securityFollowUp}:{}), ...(run.architecturalProfile !== undefined ? { profile: run.architecturalProfile } : {}) } }],
    revisions: revision ? [...project.revisions, revision] : project.revisions,
  };
}
type PendingRequest = { projectId: string; requestId: string; base: ReturnType<typeof snapshotFor> | null; profile?: ArchitecturalProfile | null };
const pendingKeyFor = () => cloudMode ? `ostya.architecture-request.${currentIdentity()?.owner || "signed-out"}` : "ostya.architecture-request.v1";
const retryKeyFor = () => `ostya.architecture-retries.${cloudMode ? currentIdentity()?.owner || "signed-out" : "local"}`;
const readRetries = () => { try { return parseArchitectureRetries(sessionStorage.getItem(retryKeyFor())); } catch { return {}; } };
export function useArchitectureAgent(setProjects: Dispatch<SetStateAction<Project[]>>, settings: ArchitecturalSettings = emptyArchitecturalSettings(), customServices:CustomService[] = [],accountSecurity:AccountSecuritySettings=emptyAccountSecurity()) {
  const securitySettingsRef=useRef(accountSecurity);useEffect(()=>{securitySettingsRef.current=accountSecurity},[accountSecurity]);
  const customServicesRef=useRef(customServices);useEffect(()=>{customServicesRef.current=customServices},[customServices]);
  const settingsRef=useRef(settings);useEffect(()=>{settingsRef.current=settings},[settings]);
  const [pending,setPending]=useState(false),[stage,setStage]=useState("");
  const [issue,setIssue]=useState<{projectId:string;message:string}|null>(null);
  const [failures,setFailures]=useState<ArchitectureRetryEntries>(readRetries);
  const entries=useRef(failures);
  const remember=useCallback((projectId:string,entry?:ArchitectureRetryEntry)=>{
    const next={...entries.current};delete next[projectId];if(entry)next[projectId]=entry;
    entries.current=parseArchitectureRetries(JSON.stringify(next));setFailures(entries.current);
    try{sessionStorage.setItem(retryKeyFor(),JSON.stringify(entries.current));}catch{/* Optional recovery IDs only. */}
  },[]);
  const [draft,setDraft]=useState(""),[draftProjectId,setDraftProjectId]=useState("");
  const [profileInUse,setProfileInUse]=useState<{projectId:string;profile:ArchitecturalProfile|null}|null>(null);
  const [status,setStatus]=useState<InfrastructureStatus|null>(null);
  const active=useRef<(PendingRequest&{abort:AbortController})|null>(null);
  // Admission/transport failures can be resubmitted idempotently in this session.
  // Accepted terminal failures replay server-owned inputs by run ID instead.
  const submissions=useRef(new Map<string,{body:object;context:ArchitectureRetryContext}>());
  const checkStatus=useCallback(()=>{void api<InfrastructureStatus>("/api/architecture/status").then(setStatus).catch(()=>setStatus(null));},[]);
  const currentContext=useCallback((project:Project):ArchitectureRetryContext=>{
    const profile=resolveArchitecturalProfile(settingsRef.current,project);
    if(project.architecturalProfileId&&!profile)throw Error("The architectural profile is unavailable. Choose a profile and send a new message.");
    const policy=freezeSecurityPolicy(securitySettingsRef.current,project,profile);
    if(project.accountSecurityBaselineId&&project.accountSecurityBaselineId!=="default"&&!policy.baseline)throw Error("The selected account baseline is archived or unavailable. Choose an active baseline or explicitly opt out.");
    return{snapshot:snapshotFor(project),profile,profileSelectionKey:profileSelectionKey(project),securityPolicy:policy,customServices:customServicesRef.current};
  },[]);
  const stop=useCallback(()=>{
    const request=active.current;if(!request)return;
    request.abort.abort();active.current=null;
    void api(`/api/projects/${request.projectId}/architecture/${request.requestId}/cancel`,{}).catch(()=>{});
    setPending(false);setStage("");
    try{sessionStorage.removeItem(pendingKeyFor());}catch{/* In-memory cancellation still works. */}
  },[]);
  const follow=useCallback(async(request:PendingRequest&{abort:AbortController},initial?:ArchitectureRun)=>{
    let terminal=false,completed=false,retainRecovery=false;
    try{
      if(initial)setProfileInUse({projectId:request.projectId,profile:initial.architecturalProfile!==undefined?initial.architecturalProfile:request.profile||null});
      if(initial?.preview)setDraft(initial.preview.text);
      const run=initial&&initial.state!=="running"?initial:await watchArchitectureRun(request.projectId,request.requestId,request.abort.signal,update=>{
        if(active.current===request&&!request.abort.signal.aborted){setStage(update.stage);setDraft(update.text);}
      });
      if(active.current!==request||request.abort.signal.aborted)return;
      terminal=true;
      if(run.id!==request.requestId||run.projectId!==request.projectId)throw Error("The saved response belongs to another request.");
      if(run.preview)setDraft(run.preview.text);
      if(run.state!=="completed")throw Error(run.error||"The response was stopped. Retry explicitly or send a new message.");
      completed=true;setDraft("");
      if(cloudMode){await loadCloud();if(active.current===request&&!request.abort.signal.aborted)remember(request.projectId);return;}
      await validateRunBase(run,request.base!);
      setProjects(previous=>previous.map(p=>{
        if(p.id!==run.projectId)return p;
        try{return applyVerifiedArchitectureRun(p,run,request.base!);}
        catch(e){queueMicrotask(()=>setIssue({projectId:p.id,message:(e as Error).message}));return p;}
      }));
      remember(request.projectId);
    }catch(e){
      if(active.current!==request||request.abort.signal.aborted)return;
      const message=(e as Error).message;
      setIssue({projectId:request.projectId,message});
      if(!completed)remember(request.projectId,{requestId:request.requestId,mode:terminal?"retry":"reconnect",message});
      retainRecovery=!terminal&&!(e as Error&{status?:number}).status;
    }finally{
      if(active.current===request){active.current=null;setPending(false);setStage("");
        if(!retainRecovery)try{sessionStorage.removeItem(pendingKeyFor());}catch{/* Optional recovery IDs. */}
      }
    }
  },[setProjects,remember]);
  const launch=useCallback((projectId:string,requestId:string,base:PendingRequest["base"],profile:ArchitecturalProfile|null,body?:object,verification?:ArchitectureRetryContext)=>{
    if(active.current)return;
    const request={projectId,requestId,base,profile,abort:new AbortController()};active.current=request;
    setPending(true);setIssue(null);setStage(body?"Connecting to your architect…":"Reconnecting to your response…");setDraft("");setDraftProjectId(projectId);setProfileInUse({projectId,profile});
    remember(projectId);
    if(body&&verification){submissions.current.set(requestId,{body:structuredClone(body),context:structuredClone(verification)});while(submissions.current.size>20)submissions.current.delete(submissions.current.keys().next().value!);}
    try{sessionStorage.setItem(pendingKeyFor(),JSON.stringify(cloudMode?{projectId,requestId}:{projectId,requestId,base,profile}));}catch{/* Optional recovery IDs only in hosted mode. */}
    void(async()=>{
      let run:ArchitectureRun;
      // Keep the admission acknowledgement: Stop can then cancel a request
      // whose record did not exist when the first cancellation reached it.
      if(body)run=await api(`/api/projects/${projectId}/architecture`,body);
      else{
        try{run=await api(`/api/projects/${projectId}/architecture/${requestId}`,undefined,request.abort.signal);}
        catch(e){
          const original=submissions.current.get(requestId);
          if((e as Error&{status?:number}).status!==404)throw e;
          if(!original||!verification)throw Object.assign(Error("The original request is unavailable. Send your message again; no replacement prompt was submitted."),{status:404});
          assertArchitectureRetryContext(original.context,verification);
          run=await api(`/api/projects/${projectId}/architecture`,original.body);
        }
      }
      if(active.current!==request||request.abort.signal.aborted){void api(`/api/projects/${projectId}/architecture/${requestId}/cancel`,{}).catch(()=>{});return;}
      submissions.current.delete(requestId);
      await follow(request,run);
    })().catch(e=>{
      if(active.current!==request||request.abort.signal.aborted)return;
      const message=(e as Error).message;setIssue({projectId,message});
      const rejectedRetry=(e as Error&{status?:number}).status && (e as Error&{status:number}).status<500 && body && 'retryRunId' in body && typeof body.retryRunId==='string';
      remember(projectId,rejectedRetry?{requestId:body.retryRunId as string,mode:"retry",message}:{requestId,mode:"reconnect",message});
      setPending(false);setStage("");active.current=null;
      if((e as Error&{status?:number}).status)try{sessionStorage.removeItem(pendingKeyFor());}catch{/* Optional recovery IDs. */}
    });
  },[follow,remember]);
  useEffect(()=>{
    checkStatus();
    try{
      const saved=JSON.parse(sessionStorage.getItem(pendingKeyFor())||"null") as PendingRequest|null;
      if(saved?.requestId&&saved.projectId&&(saved.base||cloudMode))launch(saved.projectId,saved.requestId,saved.base,saved.profile||null);
    }catch{/* Optional recovery storage unavailable. */}
    return()=>{active.current?.abort.abort();active.current=null;};
  },[checkStatus,launch]);
  const send=useCallback((project:Project,text:string,context?:ServiceContext,_isRetry=false,agentDesignChange?:AgentDesignChange,securityClarification?:{reportId:string;findingId:string},enterpriseClarification?:import("../../shared/enterprise-clarification").EnterpriseClarification)=>{
    if(active.current||!text.trim())return;
    try{
      const conflict=architectureProviderConflict(text,project.provider);if(conflict)throw Error(conflict);
      if(cloudMode&&text.trim().length>6000)throw Error("Your message exceeds 6,000 characters. Split it into smaller requests; your design is unchanged.");
      const verification=currentContext(project),base=verification.snapshot,profile=verification.profile||null;
      const messages=[...project.messages,{id:uid(),role:"user" as const,text:text.trim(),...(enterpriseClarification?{enterpriseClarification}:{}),...(context?{serviceContext:context}:{})}];
      const history=serializeArchitectureHistory(messages),selected=context&&project.revisions.find(r=>r.id===context.revisionId),requestId=uid();
      const body={requestId,...(cloudMode?{revisionId:base.revision.id,text:text.trim()}:{snapshot:base}),agentDesignChange,securityClarification,enterpriseClarification,
        followUpRunId:project.messages.filter(m=>m.role==="assistant").at(-1)?.agent?.runId,
        securityPolicy:verification.securityPolicy,architecturalProfile:profile,profileSelectionKey:verification.profileSelectionKey,customServices:verification.customServices,messages:history,
        selection:selected&&context?{serviceId:context.serviceId,...(cloudMode?{revisionId:selected.id}:{snapshot:snapshotFor(project,selected)}),readOnly:selected.id!==base.revision.id}:null};
      setProjects(previous=>previous.map(p=>p.id===project.id?{...p,messages}:p));
      launch(project.id,requestId,base,profile,body,verification);
      return requestId;
    }catch(e){setIssue({projectId:project.id,message:(e as Error).message});}
  },[currentContext,launch,setProjects]);
  const retry=useCallback((project:Project)=>{
    if(active.current)return;checkStatus();
    const entry=entries.current[project.id];
    if(!entry){setIssue({projectId:project.id,message:"There is no saved failed request for this design. Send a new message."});return;}
    try{
      const verification=currentContext(project),profile=verification.profile||null;
      if(entry.mode==="reconnect"){launch(project.id,entry.requestId,verification.snapshot,profile,undefined,verification);return;}
      const requestId=uid(),body=cloudMode?{requestId,retryRunId:entry.requestId,revisionId:verification.snapshot.revision.id}:{requestId,retryRunId:entry.requestId,snapshot:verification.snapshot,architecturalProfile:profile,profileSelectionKey:verification.profileSelectionKey,securityPolicy:verification.securityPolicy,customServices:verification.customServices};
      launch(project.id,requestId,verification.snapshot,profile,body,verification);
    }catch(e){setIssue({projectId:project.id,message:(e as Error).message});}
  },[checkStatus,currentContext,launch]);
  return{pending,stage,status,draft,draftProjectId,profileInUse,send,stop,retry,
    error:issue?.message||"",errorFor:(projectId:string)=>issue?.projectId===projectId?issue.message:failures[projectId]?.message||"",
    clearError:()=>setIssue(null)};
}
