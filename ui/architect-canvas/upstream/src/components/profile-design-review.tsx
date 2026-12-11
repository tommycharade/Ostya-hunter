import {useDesignQuality} from "@/lib/design-quality";
import { cloudMode, cloudReview } from "@/lib/cloud-client";
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, CircleHelp, ClipboardCheck, LoaderCircle, OctagonAlert, RotateCw, TriangleAlert } from "lucide-react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { baselineProfileReview, profileReviewSchema, reviewFingerprint } from "../../shared/profile-review";
import type { ProfileReview, ProfileReviewItem } from "../../shared/profile-review";
import type { ArchitecturalProfile } from "../../shared/architectural-profiles";
import type { Project, Revision } from "@/lib/demo";
import { regionFor } from "@/lib/demo";
import { snapshotFor } from "@/lib/architecture-agent";
import { getServices } from "@/lib/service-details";
import { useSaved } from "@/lib/storage";

const reviewCacheSchema=z.array(profileReviewSchema).max(8);
const validCache=(value:unknown):value is z.infer<typeof reviewCacheSchema>=>reviewCacheSchema.safeParse(value).success;
const emptyCache=()=>[];
const sha=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))).map(b=>b.toString(16).padStart(2,"0")).join("");
const labels={met:"Met",conflict:"Conflict",gap:"Gap",unreviewed:"Needs review"};
const icons={met:CheckCircle2,conflict:OctagonAlert,gap:TriangleAlert,unreviewed:CircleHelp};
const countLabel=(status:ProfileReviewItem["status"],count:number)=>status==="met"?"met":status==="unreviewed"?"need review":`${status}${count===1?"":"s"}`;
function reviewNodes(project:Project,revision:Revision){
  if(revision.architecture.design)return revision.architecture.design.graph.nodes;
  return getServices(project,revision).map(s=>({id:s.id,label:s.name}));
}
export function ProfileDesignReview({project,revision,profile,pending}:{project:Project;revision:Revision;profile:ArchitecturalProfile|null;pending:boolean}){
  const quality=useDesignQuality(project,revision,profile,project.kind === "agent");
  const [open,setOpen]=useState(false);
  const [cache,setCache]=useSaved<ProfileReview[]>("ostya.profile-reviews.v1",emptyCache,validCache);
  const snapshot=snapshotFor(project,revision);
  const fingerprint=profile?reviewFingerprint(snapshot,profile):"";
  const [binding,setBinding]=useState({fingerprint:"",hash:""});
  const [working,setWorking]=useState<string|null>(null),[error,setError]=useState<{key:string;message:string}|null>(null);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>{
    let alive=true;
    if(fingerprint)void sha(fingerprint).then(hash=>{if(alive)setBinding({fingerprint,hash});}).catch(()=>{});
    return()=>{alive=false;active.current?.abort();};
  },[fingerprint]);
  const hash=binding.fingerprint===fingerprint?binding.hash:"";
  const report=quality.report?.profileReview || (hash?cache.find(r=>r.inputSha256===hash):undefined);
  const baseline=profile?baselineProfileReview(profile,{region:regionFor(project,revision),nodes:reviewNodes(project,revision),services:revision.architecture.design?.services,customServiceBindings:revision.architecture.design?.customServiceBindings}):[];
  // Controller-owned graph checks always win, including over an older cached row.
  const items=baseline.map(item=>item.method==="pending"?report?.items.find(r=>r.id===item.id)||item:item);
  const counts=(status:ProfileReviewItem["status"])=>items.filter(i=>i.status===status).length;
  const loading=(working===fingerprint&&!!fingerprint)||(project.kind!=="agent"&&(quality.state==="reviewing"||quality.state==="waiting"));
  const failure=(error?.key===fingerprint?error.message:"")||quality.error;
  const run=async(refresh=false)=>{
    if(project.kind!=="agent"){quality.refresh();return;}
    if(!profile||pending||(active.current&&!active.current.signal.aborted))return;
    const abort=new AbortController();active.current=abort;setWorking(fingerprint);setError(null);
    try{
      const expected=await sha(fingerprint);if(abort.signal.aborted)return;
      if(!refresh&&cache.some(r=>r.inputSha256===expected))return;
      const response=cloudMode ? new Response(JSON.stringify(await cloudReview(`/api/projects/${project.id}/profile-review`,{snapshot,refresh},abort.signal)),{status:200}) : await fetch(`/api/projects/${project.id}/profile-review`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({snapshot,profile}),signal:abort.signal});
      const data=await response.json().catch(()=>({error:"The review server returned an unreadable response. Retry the review."}));
      if(!response.ok)throw new Error(data.error||"The principle review could not complete. Retry the review.");
      const parsed=profileReviewSchema.safeParse(data);
      if(!parsed.success)throw new Error("The review response was invalid. Retry the review.");
      const reviewed=parsed.data;
      if(reviewed.inputSha256!==expected||reviewed.projectId!==project.id||reviewed.profileId!==profile.id||reviewed.revisionId!==revision.id)throw new Error("This review belongs to a different design or profile. Run the review again.");
      if(abort.signal.aborted)return;
      setCache(previous=>[reviewed,...previous.filter(r=>r.inputSha256!==expected)].slice(0,8));
    }catch(e){if(!abort.signal.aborted)setError({key:fingerprint,message:e instanceof TypeError?(cloudMode?"The review service could not connect. Check your connection and retry.":"The local review server is unavailable. Start npm run dev, then retry."):(e as Error).message});}
    finally{if(active.current===abort){active.current=null;setWorking(null);}}
  };
  const stop=()=>{if(project.kind!=="agent"){void quality.cancel();return;}active.current?.abort();active.current=null;setWorking(null);setError({key:fingerprint,message:"Review stopped. The saved design is unchanged."});};
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (next && project.kind === "agent" && profile?.principles.length && !report && !loading) void run();
  };
  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild><button type="button" className="profile-review-summary" aria-label="Review architectural principles">
      <ClipboardCheck aria-hidden="true"/><span className="profile-review-summary-title">Profile review</span>
      {profile?<span className="profile-review-counts">{(["met","conflict","gap","unreviewed"] as const).filter(s=>counts(s)).map(s=><span key={s} data-status={s}>{counts(s)} {countLabel(s,counts(s))}</span>)}</span>:<span className="profile-review-no-profile">Select a profile to review</span>}
      {loading?<LoaderCircle className="animate-spin" aria-hidden="true"/>:<span className="profile-review-open">View</span>}
    </button></DialogTrigger>
    <DialogContent className="profile-design-review"><DialogHeader><DialogTitle>Design principle review</DialogTitle><DialogDescription>{profile?`Design v${revision.number} against ${profile.name} v${profile.version}. Findings describe the saved design, not deployed resources.`:"Choose an architectural profile in the conversation to compare its principles with this design."}</DialogDescription></DialogHeader>
      {!profile?<Empty><EmptyHeader><EmptyMedia variant="icon"><ClipboardCheck aria-hidden="true"/></EmptyMedia><EmptyTitle>No profile selected</EmptyTitle><EmptyDescription>Select a profile or workspace default in the conversation, then review this design.</EmptyDescription></EmptyHeader></Empty>:<>
        <div className="profile-review-toolbar"><div className="profile-review-totals">{(["met","conflict","gap","unreviewed"] as const).filter(s=>counts(s)).map(s=><Badge key={s} variant="outline" data-status={s}>{counts(s)} {countLabel(s,counts(s))}</Badge>)}</div>{profile.principles.length>0&&(loading?<Button variant="outline" size="sm" onClick={stop}>Stop review</Button>:<Button variant="outline" size="sm" disabled={pending} onClick={()=>void run(true)}><RotateCw aria-hidden="true"/>{report?"Refresh review":"Review with AI"}</Button>)}</div>
        {loading&&<p className="profile-review-progress" role="status"><LoaderCircle className="animate-spin" aria-hidden="true"/>{quality.state==="waiting"?"Waiting for your current work to finish. This review will start automatically.":"Reviewing custom principles against the design evidence…"}</p>}
        {pending&&<p className="profile-review-note">The agent is updating the architecture. Review the new revision when it is ready.</p>}
        {failure&&<p className="profile-review-error" role="alert">{failure}</p>}
        <div className="profile-review-items" role="region" aria-label="Principle findings" tabIndex={0}>{items.map(item=>{const Icon=icons[item.status];return <section className="profile-review-item" key={item.id} data-status={item.status}>
          <div className="profile-review-item-heading"><Icon aria-hidden="true"/><h3>{item.principle}</h3><Badge variant="outline">{labels[item.status]}</Badge></div>
          <p className="profile-review-method">{item.method==="graph"?"Graph check":item.method==="ai"?"AI design review":"Not assessed yet"}</p><p>{item.explanation}</p>
          {item.evidence.length>0&&<details><summary>Design evidence ({item.evidence.length})</summary><ul>{item.evidence.map((e,i)=><li key={i}><span>{e.sourceId.startsWith("node:")?"Service":e.sourceId.startsWith("service:")?"Service description":e.sourceId.startsWith("review:")?"Open design question":e.sourceId.startsWith("assumption:")?"Design assumption":e.sourceId==="region"?"Design region":"Design detail"}</span><blockquote>{e.quote}</blockquote></li>)}</ul></details>}
          {item.status!=="met"&&<p className="profile-review-next-step"><strong>Next step</strong> {item.nextStep}</p>}
        </section>;})}</div>
        <p className="profile-review-note">{report?`Custom principles reviewed ${new Intl.DateTimeFormat("en-GB",{dateStyle:"medium",timeStyle:"short"}).format(new Date(report.reviewedAt))}${report.model?` · ${report.model}`:""}. `:""}Findings are retained while relevant evidence and the selected profile stay unchanged. Other changes receive a new, revision-bound review.</p>
      </>}
    </DialogContent>
  </Dialog>;
}
