import { z } from "zod";
import { LayoutFailure, layoutVersionSchema, saveLayoutSchema } from "../../shared/diagram-layout.ts";
import type { LayoutSave, LayoutVersion } from "../../shared/diagram-layout.ts";
import { snapshotForProject } from "../../shared/design-snapshot.ts";
import type { DesignSnapshot } from "../../shared/design-snapshot.ts";
import type { Project } from "./demo.ts";
import { nextLayoutVersion, presentationDigest, sameLayout, verifyCustomLayout, verifyLayoutSave } from "../../shared/diagram-layout-version.ts";
import { cloudApi, cloudMode } from "./cloud-client.ts";
import { localProjectTransaction } from "./local-project-lock.ts";
import { readSaved } from "./storage-recovery.ts";

let embedded: { project: Project; historical: boolean } | undefined;

export function bindEmbeddedLayoutProject(project: Project, historical: boolean) {
  embedded = { project, historical };
}

export const layoutStorageKey = (p: string, r: string) =>
  (embedded ? "ostya-hunter.diagram-layout.v1." : "ostya.diagram-layout.v1.") + p + "." + r;
const receipt=z.object({id:z.string().uuid(),digest:z.string().length(64),layoutVersion:z.number().int().nonnegative()}).strict();
const envelope=z.object({schemaVersion:z.literal(1),versions:z.array(layoutVersionSchema),receipts:z.array(receipt)}).strict();
export const layoutRoute=(p:string,r:string)=>`/api/projects/${p}/revisions/${r}/layout`;

function read(raw:string|null,p:string,r:string) {
  const session=readSaved({getItem:()=>raw,setItem:()=>{}},p+":"+r,
    ()=>({schemaVersion:1 as const,versions:[],receipts:[]}),
    (x):x is z.infer<typeof envelope>=>{
      const parsed=envelope.safeParse(x);
      return parsed.success&&parsed.data.versions.every((v,i)=>v.projectId===p&&v.revisionId===r&&v.layoutVersion===i+1&&v.parentVersion===i)&&
        parsed.data.receipts.every(entry=>entry.layoutVersion<=parsed.data.versions.length)&&
        new Set(parsed.data.receipts.map(entry=>entry.id)).size===parsed.data.receipts.length;
    });
  if (session.recovery) throw new Error("Saved layout data could not be read. Its original bytes are available in browser storage.");
  return session.value;
}

function assertCurrentProject(p:string,r:string,latest:boolean,snapshot?:DesignSnapshot) {
  const projects = embedded ? [embedded.project] : JSON.parse(localStorage.getItem("ostya.projects.v1") ?? "[]") as Project[];
  const item=projects.find(project=>project.id===p);
  const revision=item?.revisions.find(v=>v.id===r);
  const recycled = embedded ? [] : JSON.parse(localStorage.getItem("ostya.recycle-bin.v1") ?? "[]") as { projects?: { id: string }[] }[];
  if (!item||!revision||recycled.some(e=>e.projects?.some(project=>project.id===p)))
    throw new LayoutFailure("staleBasis","This project or revision is no longer available.");
  if (latest && (embedded?.historical || item.revisions.at(-1)?.id !== r))
    throw new LayoutFailure("staleBasis","A new design revision was saved. Your layout draft can still be inspected.");
  if(snapshot){
    const saved=snapshotForProject(item,revision);
    if(saved.provider!==snapshot.provider||saved.kind!==snapshot.kind||saved.region!==snapshot.region||
      !sameLayout(saved.revision,snapshot.revision))
      throw new LayoutFailure("staleBasis","The saved revision no longer matches this layout draft.");
  }
}

export async function readDiagramLayout(p:string,r:string,version?:number,latest=false) {
  if (cloudMode) {
    const query=new URLSearchParams();
    if(version!==undefined)query.set("version",String(version));
    if(latest)query.set("latest","1");
    return (await cloudApi<{layout:LayoutVersion|null}>(layoutRoute(p,r)+(query.size?"?"+query:""))).layout;
  }
  const result=await localProjectTransaction(layoutStorageKey(p,r),raw=>{
    if(embedded||raw!==null||latest||localStorage.getItem("ostya.projects.v1")!==null)assertCurrentProject(p,r,latest);
    const data=read(raw,p,r);
    return (version===undefined?data.versions.at(-1):data.versions[version-1])??null;
  });
  if(version!==undefined&&!result)throw new LayoutFailure("staleBasis","This layout version is unavailable.");
  if(result&&await presentationDigest(result.presentation)!==result.draftDigest)
    throw new LayoutFailure("staleBasis","Saved layout data could not be verified. Its original bytes remain in browser storage.");
  return result;
}

export async function saveDiagramLayout(snapshot:DesignSnapshot,raw:LayoutSave) {
  if (cloudMode) return (await cloudApi<{layout:LayoutVersion|null}>(layoutRoute(snapshot.projectId,snapshot.revision.id),raw)).layout;
  const request=saveLayoutSchema.parse(raw),p=snapshot.projectId,r=snapshot.revision.id;
  const digest=await verifyLayoutSave(snapshot,request);
  // Read immutable restore data before taking the synchronous write lock.
  const restore=request.change.action==="restore"?await readDiagramLayout(p,r,request.change.version):null;
  if (restore?.presentation.mode==="custom") await verifyCustomLayout(snapshot,restore.presentation);
  return localProjectTransaction(layoutStorageKey(p,r),(raw,write)=>{
    assertCurrentProject(p,r,false);
    const data=read(raw,p,r);
    const replay=data.receipts.find(entry=>entry.id===request.mutationId);
    if (replay) {
      if (replay.digest!==digest) throw new LayoutFailure("staleBasis","This save ID was previously used for different edits.");
      return data.versions[replay.layoutVersion-1]??null;
    }
    assertCurrentProject(p,r,true,snapshot);
    const {changed,saved}=nextLayoutVersion(p,r,data.versions.at(-1)??null,request,restore,new Date().toISOString());
    if (changed) data.versions.push(saved);
    data.receipts.push({id:request.mutationId,digest,layoutVersion:saved?.layoutVersion??0});
    // One atomic envelope. A quota error preserves the prior head and receipts.
    write(JSON.stringify(data));
    return saved;
  });
}

export async function purgeLocalDiagramLayouts(projectId:string,revisions:readonly {id:string}[]) {
  if (cloudMode) return;
  const result=await fetch("/api/projects/"+projectId+"/layout/proposals",{
    method:"DELETE",headers:{"Content-Type":"application/json"},
  });
  if(!result.ok)throw new Error("Saved layout requests could not be purged. Retry permanent deletion.");
  await Promise.all(revisions.map(r=>localProjectTransaction(layoutStorageKey(projectId,r.id),(_raw,write)=>write(null))));
}
