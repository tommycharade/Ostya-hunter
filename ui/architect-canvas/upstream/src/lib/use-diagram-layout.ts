import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { emptyLayout, LayoutFailure, layoutLimit, layoutPlanSchema } from "../../shared/diagram-layout.ts";
import type { CustomLayout, LayoutDraft, LayoutOperation, LayoutPresentation, LayoutProposalInput, LayoutProposalRun, LayoutVariant,
  LayoutSave, LayoutSelection, LayoutVersion } from "../../shared/diagram-layout.ts";
import { applyLayoutOperations, composeLayout } from "../../shared/diagram-layout-geometry.ts";
import { bindLayout, verifyLayoutBasis } from "../../shared/diagram-layout-identity.ts";
import { automaticLayout, presentationDigest, sameLayout } from "../../shared/diagram-layout-version.ts";
import { designSnapshotSchema } from "../../shared/design-snapshot.ts";
import type { DesignSnapshot } from "../../shared/design-snapshot.ts";
import type { Project, Revision } from "./demo.ts";
import { cloudApi, cloudMode, currentIdentity, watchCloudRun } from "./cloud-client.ts";
import { layoutRoute, layoutStorageKey, readDiagramLayout, saveDiagramLayout } from "./diagram-layout-store.ts";
import type { ServiceContext } from "./service-details.ts";
import type { RenderedDiagram } from "./mermaid-renderer.ts";
import { localProjectCommitted } from "./local-project-lock.ts";
import { composeLayoutArtwork, verifyLayoutArtwork } from "./diagram-layout-renderer.ts";

type EditState = {
  base:RenderedDiagram;
  value:CustomLayout;
  mode:LayoutPresentation["mode"];
  proposalRunId?:string;
};
type Edit = EditState & {
  snapshot:DesignSnapshot;
  history:EditState[];
  future:EditState[];
  expected:number;
  prior:LayoutVersion|null;
};
type Preview = {run:LayoutProposalRun;input:LayoutProposalInput;edit:Edit;result:EditState};
export type LayoutChatStatus = {id?:string;request?:string;stage:string;text?:string;busy:boolean;preview?:boolean;architectureRequest?:string;architectureSelection?:ServiceContext};
export type LayoutComposer = {
  selection?:string;ready:boolean;busy:boolean;
  request:(text:string)=>Promise<void>;
  stop:()=>void;
  canLeave:()=>boolean;
  showPreview:()=>void;
};

const failure=(e:unknown)=>e instanceof Error?e.message:"This layout could not be edited.";
const hasOverrides=(draft:LayoutDraft)=>Boolean(draft.edges.length||draft.nodes.length);
const displayPresentation=(edit:EditState):LayoutPresentation=>edit.mode==="custom"?edit.value:automaticLayout;
const editState=({base,value,mode,proposalRunId}:Edit):EditState=>({base,value,mode,proposalRunId});
const editedMode=(edit:Edit,draft:LayoutDraft):EditState["mode"]=>
  hasOverrides(draft)||edit.prior?.presentation.mode==="custom"&&edit.mode==="custom"?"custom":"automatic";
const handleKey=(p:string,r:string)=>"ostya.layout-request."+(currentIdentity()?.owner??"local")+"."+p+"."+r;
function applyArtwork(base:RenderedDiagram,value:CustomLayout) {
  const scene=composeLayout(value.baseGeometry,value.overrides);
  const image=composeLayoutArtwork(base,scene,value.baseGeometry);
  return {image,scene};
}
type ActiveRequest = {abort:AbortController;id:string;projectId:string;revisionId:string;sent:boolean;admitted:boolean};
const disclose = (scene: NonNullable<RenderedDiagram["layout"]>["scene"],pick:LayoutSelection|null) => {
  if(!pick)return;
  if(pick.type==="node")return scene.nodes.find(n=>n.key===pick.key)?.title;
  const edge=scene.edges.find(e=>e.key===pick.key);
  const title=(key:string)=>scene.nodes.find(n=>n.key===key)?.title??key;
  return edge && [title(edge.from)+" → "+title(edge.to),edge.label].filter(Boolean).join(" · ");
};

async function requestJson<T>(path:string,body?:unknown,signal?:AbortSignal):Promise<T>{
  if(cloudMode)return cloudApi<T>(path,body,body===undefined?"GET":"POST",signal);
  const r=await fetch(path,{signal,method:body===undefined?"GET":"POST",
    headers:body===undefined?undefined:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
  const value=await r.json();
  if(!r.ok)throw Object.assign(new Error(value.error||"This request could not be completed."),{status:r.status});
  return value;
}

async function watchLayout(p:string,r:string,id:string,signal:AbortSignal,onProgress:(stage:string,text:string)=>void) {
  const path=layoutRoute(p,r)+"/proposals/"+id;
  if(cloudMode)return watchCloudRun<LayoutProposalRun>(p,id,signal,value=>onProgress(value.stage,value.text),path);
  const source=new EventSource(path+"/events");
  let wake:(()=>void)|undefined;
  source.addEventListener("update",event=>{
    const value=JSON.parse(event.data);
    onProgress(value.stage,value.text);
    if(value.state!=="running") {source.close();wake?.();}
  });
  signal.addEventListener("abort",()=>{source.close();wake?.();},{once:true});
  try {
    while(!signal.aborted) {
      const run=await requestJson<LayoutProposalRun>(path,undefined,signal);
      if(run.state!=="running"&&run.state!=="queued")return run;
      onProgress(run.stage,run.text??"");
      await new Promise<void>(resolve=>{const timer=setTimeout(resolve,1000);wake=()=>{clearTimeout(timer);resolve();};});
    }
    throw new DOMException("Stopped","AbortError");
  } finally {source.close();}
}

function sessionHandle(p:string,r:string,id?:string|null) {
  try {
    const key=handleKey(p,r);
    if(id===undefined)return sessionStorage.getItem(key);
    if(id===null)sessionStorage.removeItem(key);
    else sessionStorage.setItem(key,id);
  } catch { /* Reconnect is optional when the browser disables session storage. */ }
  return null;
}

export function useDiagramLayout(project:Project,revision:Revision,rendered:RenderedDiagram|null,historical:boolean,
  renderVariant:(variant:LayoutVariant)=>Promise<RenderedDiagram>, renderAutomatic:()=>Promise<RenderedDiagram>,
  onChat?: (value:LayoutChatStatus|null)=>void) {
  const [saved,setSaved]=useState<{key:string;version:LayoutVersion|null;error?:string}>();
  const [basisCheck,setBasisCheck]=useState<{value:CustomLayout;error?:string}>();
  const [reconnectVisible,setReconnectVisible]=useState(false);
  const [automatic,setAutomatic]=useState(false);
  const [edit,setEdit]=useState<Edit|null>(null);
  const [draftScene,setDraftScene]=useState<ReturnType<typeof composeLayout>>();
  const [selection,setSelection]=useState<LayoutSelection|null>(null);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [architectureRequest,setArchitectureRequest]=useState("");
  const [saving,setSaving]=useState(false);
  const [resetting,setResetting]=useState(false);
  const [planning,setPlanning]=useState(false);
  const [retry,setRetry]=useState(0);
  const [failedSave,setFailedSave]=useState(false);
  const [crowded,setCrowded]=useState<string[]>([]);
  const savedRequest=useRef<LayoutSave|null>(null);
  const active=useRef<ActiveRequest|null>(null);
  const recovered=useRef(new Set<string>());
  const cancelled=useRef(new Set<string>());
  const suppressed=useRef(new Set<string>());
  const {id:p, name, description, provider, kind, region}=project, r=revision.id;
  const recordKey=layoutStorageKey(p,r);
  const current=saved?.key===recordKey?saved:undefined;
  const currentVersion=current?.version??null;
  const stale=!!edit&&(edit.snapshot.projectId!==p||edit.snapshot.revision.id!==r||historical||
    current?.error!==undefined||edit.expected!==(currentVersion?.layoutVersion??0));
  const dirty=useMemo(()=>!!edit&&!sameLayout(displayPresentation(edit),currentVersion?.presentation??automaticLayout),[edit,currentVersion]);
  const savedBase=currentVersion?.presentation.mode==="custom"&&!automatic?currentVersion.presentation:null;
  const checked=savedBase&&basisCheck?.value===savedBase?basisCheck:null;
  const variant=(preview?.result.base??edit?.base)?.layout?.scene.variant??(!checked?.error?savedBase?.binding.variant:undefined);
  const kindMatch=useCallback((image:RenderedDiagram|null)=>!!image?.layout&&(!variant||sameLayout(image.layout.scene.variant,variant)),[variant]);
  const scoped=rendered&&kindMatch(rendered)?rendered:null;
  const snapshot=useCallback(()=>designSnapshotSchema.parse({
    projectId:p,name,description,provider,kind,region:revision.architecture.region||region,revision,
  }),[p,name,description,provider,kind,region,revision]);
  const canEdit=Boolean(current&&!current.error&&scoped?.layout&&!historical&&(!savedBase||checked&&!checked.error));

  useEffect(()=>{
    let active=true;
    void readDiagramLayout(p,r).then(version=>{if(active)setSaved({key:recordKey,version});},e=>{
      if(active)setSaved({key:recordKey,version:null,error:failure(e)});
    });
    return ()=>{active=false;};
  },[p,r,retry,recordKey]);

  useEffect(()=>{
    const update=(event:StorageEvent)=>{if(event.key===recordKey||event.key===null)setRetry(n=>n+1);};
    const projectChanged=()=>setRetry(n=>n+1);
    window.addEventListener("storage",update);
    window.addEventListener(localProjectCommitted,projectChanged);
    return ()=>{
      window.removeEventListener("storage",update);
      window.removeEventListener(localProjectCommitted,projectChanged);
    };
  },[recordKey]);

  useEffect(()=>{
    if(!dirty&&!preview)return;
    const before=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue="";};
    window.addEventListener("beforeunload",before);
    return ()=>window.removeEventListener("beforeunload",before);
  },[dirty,preview]);

  useEffect(()=>{
    if(!savedBase)return;
    const variant=savedBase.binding.variant;
    if(variant.rendererId==="aws-topology"&&variant.rendererVersion===1) {
      setBasisCheck({value:savedBase,error:"This saved layout uses the retired AWS renderer. Select Automatic layout to edit the new diagram."});
      return;
    }
    let mounted=true;
    void verifyLayoutBasis(snapshot(),savedBase).then(()=>{if(mounted)setBasisCheck({value:savedBase});},e=>{
      if(mounted)setBasisCheck({value:savedBase,error:failure(e)});
    });
    return ()=>{mounted=false;};
  },[savedBase,snapshot]);

  const display=useMemo(()=>{
    try {
      if(preview) {
        return applyArtwork(preview.result.base,preview.result.value);
      }
      if(edit) {
        const scene=draftScene??composeLayout(edit.value.baseGeometry,edit.value.overrides);
        return {image:composeLayoutArtwork(edit.base,scene,edit.value.baseGeometry),scene};
      }
      if(savedBase&&checked?.error) return {image:rendered,scene:rendered?.layout?.scene,error:checked.error+" Showing automatic layout."};
      if(savedBase&&checked&&scoped) return applyArtwork(scoped,savedBase);
      return {image:rendered,scene:rendered?.layout?.scene};
    } catch(e) {return {image:rendered,scene:rendered?.layout?.scene,error:failure(e)+" Showing automatic layout."};}
  },[edit,preview,draftScene,savedBase,checked,rendered,scoped]);

  const makeEdit=async()=>{
    if(edit)return edit;
    if(display.error)throw new LayoutFailure("staleBasis",display.error);
    if(!canEdit||!scoped?.layout)throw new LayoutFailure("staleBasis","Wait for the latest diagram and its saved layout to load.");
    const exact=snapshot();
    if(savedBase) await verifyLayoutBasis(exact,savedBase);
    const baseGeometry=savedBase?.baseGeometry??scoped.layout.scene;
    const binding=savedBase?.binding??await bindLayout(exact,baseGeometry);
    return {snapshot:exact,base:scoped,value:{mode:"custom" as const,binding,baseGeometry,overrides:savedBase?.overrides??emptyLayout()},
      mode:currentVersion?.presentation.mode==="custom"?"custom" as const:"automatic" as const,
      history:[],future:[],expected:currentVersion?.layoutVersion??0,prior:currentVersion};
  };
  const begin=async()=>{
    try {
      const ready=await makeEdit();
      if(latest.current.revision===r&&!latest.current.historical)setEdit(ready);
      setError("");setMessage("");
    }
    catch(e){setError(failure(e));}
  };
  const leave=()=>{
    setEdit(null);setPreview(null);setDraftScene(undefined);setSelection(null);setCrowded([]);setError("");setMessage("");setArchitectureRequest("");
    savedRequest.current=null;setFailedSave(false);
  };
  const canLeave=()=>!saving&&(!(dirty||preview)||window.confirm("Discard the unsaved diagram layout?"));
  const apply=(operation:LayoutOperation,transient=false)=>{
    if(!edit||stale||saving||resetting||preview)return false;
    try {
      const result=applyLayoutOperations(edit.value.baseGeometry,edit.value.overrides,[operation]);
      const artwork=composeLayoutArtwork(edit.base,result.scene,edit.value.baseGeometry);
      if(!transient)verifyLayoutArtwork(artwork,result.scene);
      setError("");
      if(transient) setDraftScene(result.scene);
      else {
        setDraftScene(undefined);
        if(!sameLayout(result.overrides,edit.value.overrides))setEdit({
          ...edit,value:{...edit.value,overrides:result.overrides},mode:editedMode(edit,result.overrides),
          history:[...edit.history,editState(edit)].slice(-layoutLimit.history),future:[],
        });
        savedRequest.current=null;setFailedSave(false);
      }
      return true;
    } catch(e){setDraftScene(undefined);setError(failure(e));return false;}
  };
  const automaticDraft=async(edit:Edit):Promise<EditState>=>{
    const base=await renderAutomatic();
    if(!base.layout)throw new LayoutFailure("staleBasis","Automatic layout is unavailable for this diagram.");
    const baseGeometry=base.layout.scene;
    const binding=await bindLayout(edit.snapshot,baseGeometry);
    verifyLayoutArtwork(base,baseGeometry);
    return {base,value:{mode:"custom",binding,baseGeometry,overrides:emptyLayout()},mode:"automatic"};
  };
  const reset=async()=>{
    if(!edit||stale||saving||resetting||preview)return;
    try {
      setResetting(true);setError("");
      const automatic=await automaticDraft(edit);
      if(latest.current.edit!==edit||latest.current.historical||latest.current.revision!==r)return;
      setEdit({...edit,...automatic,history:[...edit.history,editState(edit)].slice(-layoutLimit.history),future:[]});
      setDraftScene(undefined);savedRequest.current=null;setFailedSave(false);
    }catch(e){setError(failure(e));}finally{setResetting(false);}
  };
  const time=(direction:"undo"|"redo")=>{
    if(!edit||stale||saving||resetting||preview)return;
    const source=direction==="undo"?edit.history:edit.future, next=source.at(-1);
    if(!next)return;
    setDraftScene(undefined);setError("");savedRequest.current=null;setFailedSave(false);
    setEdit({...edit,...next,
      history:direction==="undo"?edit.history.slice(0,-1):[...edit.history,editState(edit)],
      future:direction==="redo"?edit.future.slice(0,-1):[...edit.future,editState(edit)]});
  };
  const forget=(id:string,revisionId=r)=>{
    if(sessionHandle(p,revisionId)===id)sessionHandle(p,revisionId,null);
    setReconnectVisible(false);
  };
  const accept=async()=>{
    if(!preview||!edit||stale||saving)return;
    try {
      const head=await readDiagramLayout(p,r,undefined,true);
      if((head?.layoutVersion??0)!==preview.input.layoutVersion||
        latest.current.revision!==r||latest.current.historical||latest.current.edit!==edit||
        preview.input.draftMode!==edit.mode||!sameLayout(preview.input.presentation,edit.value)||cancelled.current.has(preview.run.id)) {
        throw new LayoutFailure("staleBasis","The layout or revision changed while Ostya was planning. Reload before reapplying the changes.");
      }
      setEdit({...edit,...preview.result,history:[...edit.history,editState(edit)].slice(-layoutLimit.history),
        future:[],proposalRunId:preview.run.id});
      forget(preview.run.id);setPreview(null);setDraftScene(undefined);savedRequest.current=null;setFailedSave(false);
      setMessage("Changes added to the draft. Save layout to keep them.");
      onChat?.({id:preview.run.id,request:preview.input.text,stage:"Changes added to the draft",text:preview.run.plan?.message,busy:false});
    } catch(e){setError(failure(e));}
  };
  const discard=()=>{
    if(preview){
      cancelled.current.add(preview.run.id);
      forget(preview.run.id);
      onChat?.({id:preview.run.id,request:preview.input.text,stage:"Layout proposal discarded",text:preview.run.plan?.message,busy:false});
    }
    setPreview(null);setDraftScene(undefined);setMessage("");
  };
  const save=async(after?: (image:RenderedDiagram)=>void,restore?:number)=>{
    if(!current||current.error||historical||saving||resetting||stale||preview)return;
    if(restore===undefined&&(!edit||!dirty||display.error))return;
    try {
      setSaving(true);setError("");setDraftScene(undefined);
      const presentation=edit?displayPresentation(edit):automaticLayout;
      if(restore===undefined && display.image && display.scene)verifyLayoutArtwork(display.image,display.scene);
      if(restore!==undefined) {
        const prior=await readDiagramLayout(p,r,restore);
        if(prior?.presentation.mode==="custom"){
          const base=await renderVariant(prior.presentation.binding.variant);
          const artwork=applyArtwork(base,prior.presentation);
          verifyLayoutArtwork(artwork.image,artwork.scene);
        }
      }
      const change:LayoutSave["change"]=restore===undefined?{action:"save",presentation,draftDigest:await presentationDigest(presentation),
        ...(edit?.proposalRunId?{proposalRunId:edit.proposalRunId}:{})}:{action:"restore",version:restore};
      const request= savedRequest.current&&sameLayout(savedRequest.current.change,change)?savedRequest.current:
        {mutationId:crypto.randomUUID(),expectedLayoutVersion:currentVersion?.layoutVersion??0,change};
      savedRequest.current=request;
      const displayed=display.image;
      const version=await saveDiagramLayout(edit?.snapshot??snapshot(),request);
      setSaved({key:recordKey,version});setAutomatic(false);leave();setMessage(restore===undefined?"Layout saved.":"Previous layout restored.");
      if(displayed)after?.(displayed);
    }catch(e) {setError(failure(e));setFailedSave(true);}
    finally{setSaving(false);}
  };
  const present=async(run:LayoutProposalRun,starting:Edit|undefined,restoreDraft:boolean)=>{
    if(cancelled.current.has(run.id))return;
    if(run.state!=="completed"){
      forget(run.id,run.revisionId);
      const text=run.error??(run.state==="cancelled"?"Layout request stopped.":"Layout request did not finish.");
      setMessage(text);onChat?.({id:run.id,request:run.input?.text,stage:text,busy:false});return;
    }
    const input=run.input;
    if(!input)return;
    const plan=run.plan&&layoutPlanSchema.parse(run.plan);
    const text=run.obstruction?.message??plan?.message??"Layout response ready.";
    const outdated=latest.current.revision!==input.presentation.binding.revisionId||
      latest.current.historical||latest.current.version!==input.layoutVersion||suppressed.current.has(run.id);
    if(outdated) {
      forget(run.id,run.revisionId);
      onChat?.({id:run.id,request:input.text,stage:"Earlier layout response",text,busy:false});return;
    }
    setMessage(text);
    if(plan?.outcome==="architectureChange"){
      forget(run.id,run.revisionId);
      const scene=input.presentation.baseGeometry,pick=input.selection;
      const node=pick?.type==="node"?pick.key:pick&&scene.edges.find(e=>e.key===pick.key)?.from;
      const label=disclose(scene,pick);
      const request=pick?.type==="edge"&&label?plan.request+"\n\nSelected connection: "+label:plan.request;
      const service=node&&scene.nodes.find(n=>n.key===node&&!n.fixed);
      setArchitectureRequest(request);
      onChat?.({id:run.id,request:input.text,stage:"Architecture change",text,busy:false,architectureRequest:request,
        architectureSelection:service?{serviceId:service.key,revisionId:run.revisionId}:undefined});return;
    }
    if(plan?.outcome!=="proposal"){
      forget(run.id,run.revisionId);
      onChat?.({id:run.id,request:input.text,stage:run.stage,text,busy:false});return;
    }
    let base=starting??latest.current.edit??undefined;
    if(!base&&restoreDraft){
      const snapshot=latest.current.snapshot();
      await verifyLayoutBasis(snapshot,input.presentation);
      const local=latest.current.rendered;
      const variant=input.presentation.binding.variant;
      const artwork=local?.layout&&sameLayout(local.layout.scene.variant,variant)?local:await renderVariant(variant);
      base={base:artwork,snapshot,value:input.presentation,mode:input.draftMode,history:[],future:[],expected:input.layoutVersion,prior:latest.current.head};
    }
    if(!base||input.draftMode!==(latest.current.edit?.mode??base.mode)||!sameLayout(input.presentation,latest.current.edit?.value??base.value)) {
      forget(run.id,run.revisionId);
      setMessage("The diagram draft changed while this request was running.");
      onChat?.({id:run.id,request:input.text,stage:"Earlier layout response",text,busy:false});return;
    }
    if(await presentationDigest(base.value)!==input.draftDigest)
      throw new LayoutFailure("staleBasis","The recovered draft has a different layout digest.");
    const changed=applyLayoutOperations(base.value.baseGeometry,base.value.overrides,plan.operations);
    const resetAll=plan.operations.some(op=>op.op==="resetLayout")&&!hasOverrides(changed.overrides);
    const result:EditState=resetAll?await automaticDraft(base):{
      base:base.base,value:{...base.value,overrides:changed.overrides},mode:editedMode(base,changed.overrides),
    };
    if(!resetAll)verifyLayoutArtwork(composeLayoutArtwork(base.base,changed.scene,base.value.baseGeometry),changed.scene);
    if(latest.current.revision!==input.presentation.binding.revisionId||latest.current.historical||
      latest.current.version!==input.layoutVersion||input.draftMode!==(latest.current.edit?.mode??base.mode)||
      !sameLayout(input.presentation,latest.current.edit?.value??base.value)||
      cancelled.current.has(run.id)||suppressed.current.has(run.id))return;
    setEdit(base);setSelection(input.selection);setPreview({run,input,edit:base,result});setDraftScene(undefined);
    onChat?.({id:run.id,request:input.text,stage:"Verified layout preview",text,busy:false,preview:true});
  };
  const latest=useRef({edit,revision:r,version:currentVersion?.layoutVersion??0,head:currentVersion,rendered,snapshot,historical});
  useLayoutEffect(()=>{
    latest.current={edit,revision:r,version:currentVersion?.layoutVersion??0,head:currentVersion,rendered,snapshot,historical};
  },[edit,r,currentVersion,rendered,snapshot,historical]);

  const monitor=async(run:ActiveRequest,starting?:Edit,restoreDraft=false)=>{
    try {
      const result=await watchLayout(run.projectId,run.revisionId,run.id,run.abort.signal,
        (stage,text)=>onChat?.({id:run.id,stage,text,busy:true}));
      if(!run.abort.signal.aborted)await present(result,starting,restoreDraft);
    } catch(e) {
      if(!run.abort.signal.aborted){
        const terminal=e instanceof LayoutFailure||(e as {status?:number})?.status===404;
        if(terminal)forget(run.id,run.revisionId);else setReconnectVisible(true);
        setError(failure(e));onChat?.({id:run.id,stage:"Layout response unavailable",text:failure(e),busy:false});
      }
    }
  };
  const finish=(run:ActiveRequest)=>{
    if(active.current===run){active.current=null;setPlanning(false);}
  };
  const cancelRemote=(run:ActiveRequest)=>requestJson(layoutRoute(run.projectId,run.revisionId)+"/proposals/"+run.id+"/cancel",{})
    .catch(e=>{if((e as {status?:number})?.status!==404)setError(failure(e));});
  const request=async(text:string)=>{
    if(active.current||saving||preview||historical||stale)return;
    const run={abort:new AbortController(),id:crypto.randomUUID(),projectId:p,revisionId:r,sent:false,admitted:false};
    active.current=run;
    const stopped=()=>run.abort.signal.aborted;
    try {
      setPlanning(true);setReconnectVisible(false);setError("");setArchitectureRequest("");
      onChat?.({id:run.id,request:text,stage:"Requesting a layout proposal…",busy:true});
      const draft=await makeEdit();
      const input:LayoutProposalInput={requestId:run.id,text:text.trim(),selection,layoutVersion:draft.expected,draftMode:draft.mode,
        presentation:draft.value,draftDigest:await presentationDigest(draft.value)};
      if(stopped()||latest.current.revision!==r||latest.current.historical)return;
      setEdit(draft);
      sessionHandle(p,r,run.id);
      run.sent=true;
      await requestJson(layoutRoute(p,r)+"/proposals",cloudMode?input:{snapshot:draft.snapshot,proposal:input,savedHead:draft.prior});
      run.admitted=true;
      if(stopped()){await cancelRemote(run);return;}
      await monitor(run,draft);
    }catch(e){
      if(stopped()) {if(run.sent)await cancelRemote(run);return;}
      const status=(e as {status?:number})?.status;
      if(run.sent&&!status)setReconnectVisible(true);else forget(run.id);
      setError(failure(e));onChat?.({id:run.id,request:text,stage:"Layout request failed",text:failure(e),busy:false});
    }finally{finish(run);}
  };
  const stop=()=>{
    const run=active.current;
    if(!run)return;
    cancelled.current.add(run.id);run.abort.abort();
    forget(run.id,run.revisionId);
    onChat?.({id:run.id,stage:"Layout request stopped",busy:false});
    if(run.admitted)void cancelRemote(run);
    finish(run);
  };
  const reconnect=()=>{
    const id=sessionHandle(p,r);
    if(!id||active.current)return;
    const run={abort:new AbortController(),id,projectId:p,revisionId:r,sent:true,admitted:true};
    active.current=run;setPlanning(true);setReconnectVisible(false);setError("");
    void monitor(run,undefined,true).finally(()=>finish(run));
  };
  useEffect(()=>{
    if(!current||current.error||!rendered||historical||recovered.current.has(recordKey))return;
    recovered.current.add(recordKey);
    if(sessionHandle(p,r))reconnect();
    // Reconnect only once for the loaded revision. It never submits again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[current,rendered,r,recordKey,historical]);
  useEffect(()=>()=>{active.current?.abort.abort();},[]);
  const baseForExport=async(lastSaved=false)=>{
    if(!edit&&display.error)return rendered;
    const saved=edit?.prior??currentVersion;
    if(saved?.presentation.mode!=="custom"||!lastSaved&&automatic&&!edit)
      return lastSaved&&edit&&edit.history.length?edit.history[0].base:edit?.base??scoped??rendered;
    const base=edit?.base??scoped;
    const variant=saved.presentation.binding.variant;
    const artwork=base?.layout&&sameLayout(base.layout.scene.variant,variant)?base:await renderVariant(variant);
    const result=applyArtwork(artwork,saved.presentation);
    verifyLayoutArtwork(result.image,result.scene);
    return result.image;
  };
  const cancelEdit=()=>{
    if(saving||(!stale&&!canLeave()))return;
    if(active.current)suppressed.current.add(active.current.id);
    if(preview){cancelled.current.add(preview.run.id);forget(preview.run.id);}
    leave();
  };
  return {current:currentVersion,loading:!current,canEdit,edit,artworkSource:(preview?.result.base??edit?.base)?.source,
    variant,automatic,stale,dirty,selection,preview,error:display.error||error||current?.error,
    message,architectureRequest,saving,resetting,planning,failedSave,reconnectVisible,crowded,display,begin,apply,reset,time,request,stop,reconnect,accept,discard,save,cancelEdit,canLeave,
    clearGesture:()=>setDraftScene(undefined),gestureError:(e:unknown)=>{setDraftScene(undefined);setError(failure(e));},select:(value:LayoutSelection|null)=>{setSelection(value);setCrowded([]);},
    selectCrowded:setCrowded,setAutomatic,baseForExport,reload:()=>setRetry(n=>n+1),selectionText:display.scene&&disclose(display.scene,selection)};
}
export type DiagramLayoutController=ReturnType<typeof useDiagramLayout>;
