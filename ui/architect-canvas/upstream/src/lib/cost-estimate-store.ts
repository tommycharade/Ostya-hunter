import type {CostEstimate} from "../../shared/cost-estimate";

export type PriceState={estimate:CostEstimate|null;loading:boolean;error:string;settled:boolean};
type Loader=(signal:AbortSignal,refresh:boolean)=>Promise<CostEstimate>;
/** Pricing has its own lifecycle: an AI review cannot start, reset or fail it. */
export class CostEstimateStore {
  private state:PriceState={estimate:null,loading:false,error:"",settled:false};
  private listeners=new Set<()=>void>();
  private request?:AbortController;
  private cleanup?:ReturnType<typeof setTimeout>;
  getSnapshot=()=>this.state;
  get observed(){return this.listeners.size>0;}
  subscribe=(listener:()=>void)=>{clearTimeout(this.cleanup);this.listeners.add(listener);return()=>{this.listeners.delete(listener);if(!this.observed)this.cleanup=setTimeout(()=>{if(!this.observed)this.dispose();},300);};};
  private update(value:Partial<PriceState>){this.state={...this.state,...value};for(const listener of this.listeners)listener();}
  dispose(){clearTimeout(this.cleanup);this.request?.abort();this.request=undefined;this.update({loading:false});}
  async load(loader:Loader,refresh=false){
    if(this.request||(!refresh&&this.state.settled))return;
    const request=new AbortController();this.request=request;this.update({loading:true,error:""});
    try{const estimate=await loader(request.signal,refresh);if(this.request===request&&!request.signal.aborted)this.update({estimate,settled:true});}
    catch(error){if(this.request===request&&!request.signal.aborted)this.update({error:error instanceof Error?error.message:"Prices could not be loaded. Refresh prices to retry.",settled:true});}
    finally{if(this.request===request){this.request=undefined;this.update({loading:false});}}
  }
}
const stores=new Map<string,CostEstimateStore>();
export function costEstimateStore(key:string){let store=stores.get(key);if(!store){store=new CostEstimateStore();stores.set(key,store);for(const [id,value]of stores)if(stores.size>16&&id!==key&&!value.observed){value.dispose();stores.delete(id);}}return store;}

export function assertPriceBinding(estimate:CostEstimate,expected:Pick<CostEstimate,"projectId"|"revisionId"|"revisionNumber"|"provider"|"region"|"designSha256">){
  if((Object.keys(expected) as (keyof typeof expected)[]).some(key=>estimate[key]!==expected[key]))throw new Error("The estimate does not match this saved design. Refresh prices to retry.");
}
