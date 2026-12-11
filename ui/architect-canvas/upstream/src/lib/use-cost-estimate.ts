import {useCallback,useEffect,useSyncExternalStore} from "react";
import {cloudMode,currentIdentity} from "./cloud-client";
import {infrastructureApi} from "./infrastructure-api";
import {assertPriceBinding,costEstimateStore} from "./cost-estimate-store";
import {costQuality} from "../../shared/design-quality";
import {emptyCostAssumptions} from "../../shared/cost-estimate";
import type {CostEstimate} from "../../shared/cost-estimate";
import type {Project,Revision} from "./demo";
import {snapshotFor} from "./architecture-agent";

export function useCostEstimate(project:Project,revision:Revision,disabled=false){
  const snapshot=snapshotFor(project,revision),binding=JSON.stringify(snapshot);
  const owner=cloudMode?currentIdentity()?.owner||"signed-out":"local";
  // Profiles and code formats do not change a design's prices.
  const store=costEstimateStore(owner+":"+binding);
  const state=useSyncExternalStore(store.subscribe,store.getSnapshot);
  const eligible=project.kind!=="agent"&&!!revision.architecture.design&&!revision.architecture.design.agent&&!disabled;
  const boundary=project.messages.findIndex(message=>message.role==="assistant"&&message.revision===revision.number);
  const messages=JSON.stringify(boundary<0?[]:project.messages.slice(0,boundary+1).map(({id,role,text,revision})=>({id,role,text,...(revision?{revision}:{})})));
  const load=useCallback(async(signal:AbortSignal,refresh:boolean)=>{
    const saved=JSON.parse(binding) as typeof snapshot;
    const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify({provider:saved.provider,region:saved.region,revision:saved.revision})));
    const expected=Array.from(new Uint8Array(digest)).map(b=>b.toString(16).padStart(2,"0")).join("");
    const estimate=await infrastructureApi<CostEstimate>(cloudMode?`/api/projects/${saved.projectId}/cost-estimate`:"/api/cost-estimate",cloudMode?{revisionId:saved.revision.id,refresh}:{snapshot:saved,messages:JSON.parse(messages),refresh},signal);
    assertPriceBinding(estimate,{projectId:saved.projectId,revisionId:saved.revision.id,revisionNumber:saved.revision.number,provider:saved.provider,region:saved.region,designSha256:expected});
    return estimate;
  },[binding,messages]);
  useEffect(()=>{if(eligible)void store.load(load);},[eligible,store,load]);
  const refreshPrices=()=>eligible?store.load(load,true):Promise.resolve();
  const calculated=costQuality(state.estimate,project.costAssumptions?.[revision.id]||emptyCostAssumptions());
  const cost=!state.estimate&&!state.settled?{...calculated,state:"reviewing" as const}:state.error?{...calculated,state:"unavailable" as const,percentage:null,message:state.error}:calculated;
  return {estimate:state.estimate,priceLoading:state.loading,priceError:state.error,cost,refreshPrices};
}
