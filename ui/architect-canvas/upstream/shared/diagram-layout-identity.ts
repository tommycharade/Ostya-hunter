import { reviewAwsTopology } from "./aws-topology.ts";
import { awsCanvasFrames, awsCanvasSubjects, awsSharedReferences } from "./aws-topology-presentation.ts";
import { enterpriseReferenceNodeId } from "./enterprise.ts";
import { edgeKey, checkLayoutBytes, checkScene, LayoutFailure, layoutDigest, layoutSceneSchema } from "./diagram-layout.ts";
import type { CustomLayout, LayoutBinding, LayoutScene, LayoutVariant } from "./diagram-layout.ts";
import type { DesignSnapshot } from "./design-snapshot.ts";
import type { ArchitectDesign } from "./architecture.ts";
import type { EnterpriseContext } from "./enterprise.ts";

export type LayoutIdentityEdge = { key: string; from: string; to: string; label: string; occurrence: number };
type LayoutIdentityNode = { key: string; title: string; fixed?: boolean; frame?: string };
export type LayoutIdentity = {
  nodes: LayoutIdentityNode[];
  edges: LayoutIdentityEdge[];
  frames?: Record<string,string|null>;
  fixedRoutes?: string[];
};
export const layoutEdgeId = (key: string) => "ostya_layout_" + key.replaceAll(":", "_");

export function canonicalLayoutIdentity(design: ArchitectDesign, enterprise?: EnterpriseContext): LayoutIdentity {
  const placements = new Map(design.awsTopology?.placements.map(p=>[p.nodeId,p]));
  const nodes: LayoutIdentityNode[] = design.graph.nodes.map(n=>{
    const placement = placements.get(n.id);
    return { key:n.id,title:n.label, frame:placement ? "frame:"+placement.boundaryId : n.group ? "frame:group_"+n.group : undefined,
      fixed: Boolean(placement?.spans.length || ["internet-gateway","gateway-endpoint"].includes(placement?.resourceIcon || "")) };
  });
  for (const dependency of enterprise?.dependencies ?? [])
    nodes.push({key:enterpriseReferenceNodeId(dependency.capabilityId),
      title:dependency.publication?.definition.name||enterprise?.rules.find(r=>r.capabilityId===dependency.capabilityId)?.name||"Shared capability",fixed:true});
  const occurrences = new Map<string,number>();
  const edges = design.graph.edges.map((e,i)=>{
    const id=JSON.stringify([e.from,e.to,e.label]);
    const occurrence=occurrences.get(id)??0;
    occurrences.set(id,occurrence+1);
    return { key:edgeKey(i),from:e.from,to:e.to,label:e.label,occurrence };
  });
  return {nodes,edges};
}

export const enterpriseLayoutLinkKey=(capabilityId:string,accountId:string)=>"enterprise:"+capabilityId.replaceAll("-","")+":"+accountId.replaceAll("-","");
export function mermaidLayoutIdentity(design:ArchitectDesign,enterprise?:EnterpriseContext):LayoutIdentity {
  const identity=canonicalLayoutIdentity(design,enterprise);
  const graph=design.graph;
  const frames:Record<string,string|null>={};
  const homes=new Map<string,string>();
  if(!enterprise) {
    for(const group of graph.groups)frames["frame:group_"+group.id]=null;
    for(const node of graph.nodes)if(node.group)homes.set(node.id,"frame:group_"+node.group);
  } else {
    const owned=enterprise.ownedAccountIds.map(id=>enterprise.accounts.find(a=>a.id===id)).filter(a=>!!a);
    const frameGroups=(nodes:typeof graph.nodes,prefix:string,parent:string|null)=>{
      for(const node of nodes){
        const group=node.group?"frame:"+prefix+"_"+node.group:parent;
        if(group)homes.set(node.id,group);
        if(node.group&&group)frames[group]=parent;
      }
    };
    frameGroups(graph.nodes.filter(n=>enterprise.placements[n.id]==="external"),"external",null);
    for(const owner of owned){
      const id=owner.id.replaceAll("-","");
      const frame="frame:enterprise_account_"+id;
      frames[frame]=null;
      frameGroups(graph.nodes.filter(n=>enterprise.placements[n.id]===owner.id),"account_"+id,frame);
    }
    const unresolved=graph.nodes.filter(n=>!enterprise.placements[n.id]);
    if(unresolved.length){
      frames["frame:enterprise_unresolved"]=null;
      frameGroups(unresolved,"unknown","frame:enterprise_unresolved");
    }
    for(const dependency of enterprise.dependencies){
      const provider=(dependency.publication?.providerAccounts??[]).map(a=>a.id).sort().join("_")||"unresolved";
      const frame="frame:enterprise_provider_"+provider.replaceAll("-","");
      frames[frame]=null;
      homes.set(enterpriseReferenceNodeId(dependency.capabilityId),frame);
    }
    identity.fixedRoutes=enterprise.dependencies.flatMap(dep=>owned.map(account=>enterpriseLayoutLinkKey(dep.capabilityId,account.id)));
  }
  for(const node of identity.nodes)node.frame=homes.get(node.key);
  return {...identity,frames};
}

export function sampleLayoutIdentity(provider:"AWS"|"Azure", flags:{multiZone:boolean;cache:boolean;firewall:boolean}): LayoutIdentity {
  const aws=provider==="AWS";
  const {multiZone,cache,firewall}=flags;
  const nodes:LayoutIdentityNode[]=[
    {key:"visitors",title:"Customers & clients"},{key:"edge",title:aws?"Amazon CloudFront":"Azure Front Door",frame:"frame:cloud"},
    ...(firewall?[{key:"waf",title:aws?"AWS WAF":"Azure WAF",frame:"frame:cloud"}]:[]),
    {key:"gateway",title:aws?"Application Load Balancer":"Application Gateway",frame:"frame:network"},
    {key:"apps",title:"Application tier",fixed:true},{key:"data",title:"Private data layer",fixed:true},
    {key:"appa",title:aws?"AWS Fargate Zone A":"App Service Zone A",frame:"frame:apps"},
    ...(multiZone?[{key:"appb",title:aws?"AWS Fargate Zone B":"App Service Zone B",frame:"frame:apps"}]:[]),
    ...(cache?[{key:"redis",title:aws?"Amazon ElastiCache":"Azure Managed Redis",frame:"frame:network"}]:[]),
    {key:"primary",title:aws?"Amazon RDS PostgreSQL primary":"Azure Database PostgreSQL primary",frame:"frame:data"},
    ...(multiZone?[{key:"standby",title:aws?"Amazon RDS PostgreSQL standby":"Azure Database PostgreSQL standby",frame:"frame:data"}]:[]),
  ];
  const edge=(id:string,from:string,to:string,label=""):LayoutIdentityEdge=>({key:"sample:"+id,from,to,label,occurrence:0});
  const edges=[
    ...(firewall?[edge("edge_waf","edge","waf")]:[]),
    ...(multiZone?[edge("replication","primary","standby","Replication")]:[]),
    edge("app_ingress","gateway","apps"),
    ...(cache?[edge("app_cache","apps","redis"),edge("cache_data","redis","data")]:[edge("app_data","apps","data")]),
    edge("gateway_ingress",firewall?"waf":"edge","gateway"),
    edge("viewer_https","visitors","edge","HTTPS"),
  ];
  return {nodes,edges,frames:{"frame:cloud":null,"frame:network":"frame:cloud","frame:apps":"frame:network","frame:data":"frame:network"}};
}

export function layoutIdentity(snapshot: DesignSnapshot) {
  const {design,enterprise}=snapshot.revision.architecture;
  return design ? mermaidLayoutIdentity(design,enterprise) : sampleLayoutIdentity(snapshot.provider,snapshot.revision.architecture);
}

export function layoutDesignDigest(snapshot:DesignSnapshot) {
  const {design,enterprise,multiZone,cache,firewall}=snapshot.revision.architecture;
  return layoutDigest({
    provider:snapshot.provider,kind:snapshot.kind??"architecture",region:snapshot.region,
    graph:design?.graph,topology:design?.awsTopology,
    services:design?.services.map(({nodeId,role,description})=>({nodeId,role,description})),
    customBindings:design?.customServiceBindings,customIcons:design?.customServiceSnapshots?.map(({id,iconDataUrl})=>({id,iconDataUrl})),
    enterprise:enterprise&&{placements:enterprise.placements,accounts:enterprise.accounts,ownedAccountIds:enterprise.ownedAccountIds,
      dependencies:enterprise.dependencies,rules:enterprise.rules},
    sample:design?undefined:{multiZone,cache,firewall},
  });
}

export async function bindLayout(snapshot:DesignSnapshot, baseGeometry:LayoutScene):Promise<LayoutBinding> {
  return {schemaVersion:1,projectId:snapshot.projectId,revisionId:snapshot.revision.id,viewId:"architecture",
    variant:baseGeometry.variant,designDigest:await layoutDesignDigest(snapshot),baseSceneDigest:await layoutDigest(baseGeometry)};
}

function rendererAllowed(snapshot:DesignSnapshot, variant:LayoutVariant) {
  const design=snapshot.revision.architecture.design;
  if (!design) return variant.rendererId==="sample";
  return variant.rendererId==="mermaid" ||
    (variant.rendererId==="aws-topology" && snapshot.provider==="AWS" && snapshot.kind!=="agent" && Boolean(design.awsTopology));
}

export async function verifyLayoutBasis(snapshot:DesignSnapshot, presentation:CustomLayout) {
  checkLayoutBytes(presentation);
  const scene=layoutSceneSchema.parse(presentation.baseGeometry);
  checkScene(scene);
  const binding=await bindLayout(snapshot,scene);
  if (!rendererAllowed(snapshot,scene.variant) || await layoutDigest(binding)!==await layoutDigest(presentation.binding))
    throw new LayoutFailure("staleBasis","This layout belongs to a different revision or renderer.");
  const {design,enterprise}=snapshot.revision.architecture;
  const topology=scene.variant.rendererId==="aws-topology"?design?.awsTopology:undefined;
  const displayTopology=topology&&enterprise?reviewAwsTopology(topology,enterprise).topology:topology;
  const allowed=design&&displayTopology?canonicalLayoutIdentity({...design,awsTopology:displayTopology},enterprise):layoutIdentity(snapshot);
  if (design && displayTopology) {
    for (const reference of awsSharedReferences(design.graph, displayTopology, enterprise).filter(ref => ref.bound)) {
      allowed.nodes = allowed.nodes.filter(node => node.key !== enterpriseReferenceNodeId(reference.capabilityId));
      const node = allowed.nodes.find(node => node.key === reference.id);
      if (node) node.fixed = true;
    }
  }
  const nodes=new Map(allowed.nodes.map(n=>[n.key,n]));
  const edges=new Map(allowed.edges.map(e=>[e.key,e]));
  const awsFrames=design&&displayTopology?awsCanvasFrames(design.graph,displayTopology,
    awsCanvasSubjects(design,scene.variant.rendererVersion>=2?displayTopology:undefined),scene.variant.rendererVersion,scene.variant.direction):undefined;
  const frames={...(awsFrames?.frames??allowed.frames??{})};
  if(awsFrames&&enterprise){
    const labels=[...new Set(enterprise.dependencies.map(dep=>dep.publication?.providerAccounts.map(a=>a.name).join(", ")||"Providing account unresolved"))];
    for(const index of labels.keys())frames["frame:synthetic:shared_"+index]=null;
  }
  const present=new Set(scene.frames.map(f=>f.key));
  for (const frame of scene.frames) {
    const parent=frames[frame.key];
    if (parent===undefined || frame.parent!==(parent&&present.has(parent)?parent:null))
      throw new LayoutFailure("invalidGeometry","A displayed frame has a different architecture parent.",[frame.key]);
  }
  if(scene.fixedRoutes?.some(route=>!allowed.fixedRoutes?.includes(route.key)))
    throw new LayoutFailure("invalidGeometry","The layout includes an unknown fixed connection.");
  if (scene.nodes.length!==allowed.nodes.length) throw new LayoutFailure("invalidGeometry","The layout is missing visible diagram items.");
  for (const n of scene.nodes) {
    const identity=nodes.get(n.key);
    const frame=awsFrames?.homes.get(n.key)??identity?.frame;
    if (!identity || n.title!==identity.title.slice(0,240) || identity.fixed&&!n.fixed || !n.fixed && n.parent!==(frame??null))
      throw new LayoutFailure("invalidGeometry","The layout refers to a service outside the saved presentation scope.",[n.key]);
  }
  for (const e of scene.edges) {
    const known=edges.get(e.key);
    if (!known || known.from!==e.from || known.to!==e.to || known.label!==e.label || known.occurrence!==e.occurrence)
      throw new LayoutFailure("invalidGeometry","The edited connection does not match its saved endpoints and caption.",[e.key]);
  }
  return scene;
}
