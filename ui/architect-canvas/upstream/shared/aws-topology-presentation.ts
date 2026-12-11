import { collaborationTraffic, trafficTopology } from "./aws-topology-traffic.ts";
import { enterpriseReferenceNodeId } from "./enterprise.ts";
import type { EnterpriseContext } from "./enterprise.ts";
import type { AwsBoundary, AwsPlacement, AwsTopology } from "./aws-topology.ts";
import type { ArchitectDesign } from "./architecture.ts";
import { resolveServiceIdentity } from "./service-identity.ts";
import type { ArchitectureDiagram } from "./infrastructure/diagrams.ts";

export type AwsDiagramSubject = { key: string | null; label: string; role: string; actor: boolean; recovery?: string };
type Edge = ArchitectureDiagram["edges"][number];
type Subjects = Readonly<Record<string, AwsDiagramSubject>>;

export function awsWebsiteFlows(graph: ArchitectureDiagram, topology: AwsTopology, subjects: Subjects) {
  const boundaries = new Map(topology.boundaries.map(boundary => [boundary.id, boundary]));
  const placement = new Map(topology.placements.map(item => [item.nodeId, boundaries.get(item.boundaryId)]));
  const regionOf = (nodeId: string) => {
    const home = placement.get(nodeId);
    return home?.kind === "regional" ? boundaries.get(home.parentId!) : home;
  };
  const candidates = graph.nodes.flatMap(({ id }) => {
    const edgeBoundary = placement.get(id);
    if (subjects[id]?.key !== "cloudfront" || edgeBoundary?.kind !== "global") return [];
    const outgoing = graph.edges.filter(edge => edge.from === id);
    const buckets = outgoing.filter(edge => subjects[edge.to]?.key === "s3" && /\b(?:OAC|origin access control)\b/i.test(edge.label));
    const forms = outgoing.filter(edge => subjects[edge.to]?.key === "lambda" && /\/api\/|\b(?:function URL|IAM)\b/i.test(edge.label));
    if (buckets.length !== 1 || forms.length !== 1) return [];
    const [bucket] = buckets, [form] = forms;
    const region = regionOf(bucket.to);
    if (region?.kind !== "region" || region.parentId !== edgeBoundary.parentId || regionOf(form.to)?.id !== region.id) return [];
    const topics = graph.edges.filter(edge => edge.from === form.to && subjects[edge.to]?.key === "sns" &&
      regionOf(edge.to)?.id === region.id && /\b(?:publish\w*|form\w*|email|notification\w*)\b/i.test(edge.label));
    const rewrite = outgoing.find(edge => placement.get(edge.to)?.id === edgeBoundary.id &&
      /\bCloudFront\b.*\bFunctions?\b/i.test(subjects[edge.to]?.label || "") && /\brewrit/i.test(edge.label));
    const regionLabel = region.label.match(/\b[a-z]{2}(?:-[a-z]+)+-\d\b/i)?.[0] || region.label;
    return [{ nodeId: id, accountId: region.parentId, regionLabel,
      rewriteId: rewrite?.to, origins: [bucket.to, form.to, ...(topics.length === 1 ? [topics[0].to] : [])] }];
  });
  // A shared origin still has one placement. Leave overlapping flows in their saved scopes.
  return candidates.filter(flow => !candidates.some(other => other !== flow &&
    (flow.rewriteId && flow.rewriteId === other.rewriteId || other.origins.some(id => flow.origins.includes(id)))));
}

export const awsFlowColours = {
  request: "#182a3f", origin: "#7540d8", database: "#a6249b", dns: "#536b82", supporting: "#647e98",
} as const;

export function awsHasPeerZones(topology: AwsTopology) {
  const seen = new Set<string>();
  for (const boundary of topology.boundaries) {
    if (boundary.kind !== "az" || !boundary.parentId) continue;
    if (seen.has(boundary.parentId)) return true;
    seen.add(boundary.parentId);
  }
  return false;
}

/** Keep documented data and egress paths visible when a supporting-edge hint includes them. */
export function awsPrimaryNetworkEdges(graph: ArchitectureDiagram, topology: AwsTopology, subjects: Subjects) {
  const resources = (icon: string) => new Set(topology.placements
    .filter(entry => entry.resourceIcon === icon).map(entry => entry.nodeId));
  const gateways = resources("gateway-endpoint"), nat = resources("nat-gateway"), internet = resources("internet-gateway");
  const setup = (label: string) => /\b(?:polic(?:y|ies)|permissions?|IAM|associat\w*|configur\w*|grant\w*)\b/i.test(label);
  const data = (label: string) => /\b(?:read\w*|writ\w*|put\w*|get\w*|rout\w*|access\w*|objects?|data|records?)\b/i.test(label) && !setup(label);
  const storage = new Set(graph.nodes.filter(node => ["s3", "dynamodb"].includes(subjects[node.id]?.key || node.icon || "")).map(node => node.id));
  const downstream = new Set(graph.edges.filter(edge => gateways.has(edge.from) && storage.has(edge.to) && data(edge.label))
    .map(edge => edge.from));
  const workloadEgress = (edge: Edge) => nat.has(edge.to) && !subjects[edge.from]?.actor && !setup(edge.label) &&
    /\b(?:egress|outbound|internet|external services|default route)\b/i.test(edge.label);
  const routedNat = new Set(graph.edges.filter(workloadEgress).map(edge => edge.to));
  return new Set(graph.edges.flatMap((edge, index) => {
    if (subjects[edge.from]?.actor || setup(edge.label)) return [];
    const egress = workloadEgress(edge) || routedNat.has(edge.from) && internet.has(edge.to);
    const storageTraffic = data(edge.label) && (downstream.has(edge.to) || downstream.has(edge.from) && storage.has(edge.to));
    return egress || storageTraffic ? [index] : [];
  }));
}

/** A regional bucket reached through one unambiguous VPC data path. */
export function awsRegionalS3Paths(graph: ArchitectureDiagram, topology: AwsTopology, subjects: Subjects) {
  const placements = new Map(topology.placements.map(placement => [placement.nodeId, placement]));
  const boundaries = new Map(topology.boundaries.map(boundary => [boundary.id, boundary]));
  const endpoints = topology.placements.filter(placement => placement.resourceIcon === "gateway-endpoint");
  const primary = awsPrimaryNetworkEdges(graph, topology, subjects);
  const traffic = graph.edges.filter((_, index) => primary.has(index));
  const paths = new Map<string, { endpoint: AwsPlacement; bucket: AwsPlacement; workload: string }>();
  for (const endpoint of endpoints) {
    const vpc = boundaries.get(endpoint.boundaryId);
    const region = boundaries.get(vpc?.parentId ?? "");
    if (vpc?.kind !== "vpc" || region?.kind !== "region" ||
        !topology.boundaries.some(boundary => boundary.kind === "az" && boundary.parentId === vpc.id) ||
        endpoints.some(other => other !== endpoint && other.boundaryId === vpc.id)) continue;
    const destinations = new Set(traffic.filter(edge => edge.from === endpoint.nodeId).map(edge => edge.to));
    const callers = new Set(traffic.filter(edge => edge.to === endpoint.nodeId).map(edge => edge.from));
    if (destinations.size !== 1 || callers.size !== 1) continue;

    const [id] = destinations;
    const [workload] = callers;
    const bucket = placements.get(id);
    if (bucket?.boundaryId !== region.id || subjects[id]?.key !== "s3" ||
        graph.edges.some(edge => edge.from === id || edge.to === id && edge.from !== endpoint.nodeId)) continue;
    let home = boundaries.get(placements.get(workload)?.boundaryId ?? "");
    while (home?.parentId && home.kind !== "vpc" && home.kind !== "region") home = boundaries.get(home.parentId);
    if (home?.id === vpc.id) paths.set(vpc.id, { endpoint, bucket, workload });
  }
  return paths;
}

/** Keep declared setup and telemetry off the primary paths. Exact attachment,
 * certificate and package labels identify the operation even when marked as required. */
export function awsOptionalOperations(graph: ArchitectureDiagram, topology: AwsTopology, subjects: Subjects) {
  const support = new Set(topology.supportingEdges);
  const icons = new Map(graph.nodes.map(node => [node.id, node.icon]));
  const flows = new Map(topology.presentation?.flows.map(flow => [flow.edgeIndex, flow]));
  const network = awsPrimaryNetworkEdges(graph, topology, subjects);
  const gateways = new Set(topology.placements.filter(entry => entry.resourceIcon === "internet-gateway").map(entry => entry.nodeId));
  const product = (id: string) => subjects[id]?.key ?? icons.get(id) ?? "";
  return new Set(graph.edges.flatMap((edge, index) => {
    if (network.has(index)) return [];
    const source = product(edge.from), target = product(edge.to);
    const flow = flows.get(index);
    const packageLoad = flow?.role === "dependency" &&
      /\b(?:load|pull)\b.*\b(?:jar|script|package|container image|supplied image)\b/i.test(edge.label);
    const configuration = support.has(index) &&
      (flow?.role === "configuration" || target === "cloudwatch" && /\b(?:logs?|logging|telemetry)\b/i.test(edge.label));
    const deployment = support.has(index) && target === "elastic-container-registry" &&
      (gateways.has(edge.from) || ["ecs", "fargate"].includes(source));
    return packageLoad || configuration || deployment ? [index] : [];
  }));
}

export function awsFlowKind(edge: Edge, subjects: Subjects, supporting: boolean): keyof typeof awsFlowColours {
  const source = subjects[edge.from], target = subjects[edge.to];
  const dns = /\bRoute ?53\b/i;
  const fromCloudFront = source?.key === "cloudfront" || /^(?:Amazon )?CloudFront\b/i.test(source?.label || "");
  const toDatabase = ["rds", "aurora"].includes(target?.key || "") || /^(?:Amazon )?(?:RDS|Aurora)\b/i.test(target?.label || "");
  if (source?.actor && dns.test(target?.label || "") && /\b(?:lookup|DNS|resolv\w*)\b/i.test(edge.label)) return "dns";
  if (fromCloudFront && /\bVPC[ -]origin\b/i.test(edge.label)) return "origin";
  if (toDatabase && /\b(?:5432|postgres(?:ql)?)\b/i.test(edge.label)) return "database";
  if (dns.test(source?.label || "") && target?.key === "cloudfront" && /\balias\b/i.test(edge.label)) return "supporting";
  if (fromCloudFront && /\bCloudFront\b.*\bFunctions?\b/i.test(target?.label || "") && /\brewrit/i.test(edge.label)) return "supporting";
  if (source?.key === "rds" && toDatabase && /\b(?:planned|standby|failover)\b/i.test(edge.label)) return "supporting";
  // Explicit protocol and integration descriptions take precedence over the
  // advisory list of supporting edges, which can be overbroad in model output.
  const request = source?.actor && /\bHTTPS\b/i.test(edge.label) ||
    fromCloudFront && /\bOAC\b|\/api\//i.test(edge.label) ||
    /\b(?:ALB|Application Load Balancer)\b/i.test(source?.label || "") && /\b(?:route\w*|target)\b/i.test(edge.label) ||
    source?.key === "api-gateway" && target?.key === "lambda" && /\b(?:invok\w*|integration)\b/i.test(edge.label) ||
    source?.key === "lambda" && target?.key === "dynamodb" && /\b(?:read\w*|writ\w*|quer\w*)\b/i.test(edge.label) ||
    source?.key === "lambda" && target?.key === "sns" && /\b(?:publish\w*|form\w*)\b/i.test(edge.label);
  return request || !supporting ? "request" : "supporting";
}

export function awsCanvasSubjects(design: ArchitectDesign, displayTopology?: AwsTopology): Record<string, AwsDiagramSubject> {
  const services = new Map(design.services.map(service => [service.nodeId, service]));
  const external = new Set(displayTopology?.boundaries.filter(boundary => boundary.kind === "external").map(boundary => boundary.id));
  const externalNodes = new Set(displayTopology?.placements.filter(entry => external.has(entry.boundaryId)).map(entry => entry.nodeId));
  const typedPeople = new Set(displayTopology?.presentation?.nodes.filter(node => node.kind === "person").map(node => node.nodeId));
  return Object.fromEntries(design.graph.nodes.map(({ id, label }) => {
    const service = services.get(id);
    const role = service?.role || "";
    const identity = resolveServiceIdentity({ nodeId: id, label, role, description: service?.description || "", customService: Boolean(design.customServiceBindings?.some(binding=>binding.nodeId===id)) }, "AWS");
    const namedPerson = externalNodes.has(id) && !identity.serviceKey &&
      (/^human (?:actors?|users?)(?:$|\s*:)/i.test(role.trim()) ||
      /^(?:(?:External|Storefront|End) )*(?:shoppers?|customers?|visitors?|users?|operators?)$/i.test(label) ||
      /^(?:External|Human)\b.*\b(?:shoppers?|customers?|visitors?|users?|operators?)$/i.test(role));
    const actor = identity.classification === "actor" || namedPerson || externalNodes.has(id) && !identity.serviceKey && typedPeople.has(id) || /^(?:External )?(?:End users|Clients|Staff users)\b/i.test(label);
    const recovery = ["rds", "aurora"].includes(identity.serviceKey || "") ?
      service?.description.match(/\b(?:Automatic|Automated) backups[, a-z-]+\./i)?.[0] : undefined;
    return [id, { key: identity.serviceKey, label, role, actor, recovery }];
  }));
}

/** A generic Regional services heading repeats its parent Region when it
 * contains primary workload endpoints. Their saved Region stays the same. */
export function awsWorkloadRegion(topology: AwsTopology): AwsTopology {
  const active = new Set(topology.presentation?.flows.filter(flow => flow.required).flatMap(flow => [flow.from, flow.to]));
  const groups = new Map(topology.boundaries.flatMap(boundary =>
    boundary.kind === "regional" && boundary.parentId &&
    /^(?:AWS )?Regional(?: [a-z0-9-]+){0,3} (?:services|resources)$/i.test(boundary.label) &&
    !topology.boundaries.some(child => child.parentId === boundary.id) &&
    topology.placements.some(entry => entry.boundaryId === boundary.id && active.has(entry.nodeId))
      ? [[boundary.id, boundary.parentId] as const] : []));
  if (!groups.size) return topology;
  return {
    ...topology,
    boundaries: topology.boundaries.filter(boundary => !groups.has(boundary.id)),
    placements: topology.placements.map(entry => {
      const parent = groups.get(entry.boundaryId);
      return parent ? { ...entry, boundaryId: parent } : entry;
    }),
  };
}

export function awsRegionalCanvasGroups(graph:ArchitectureDiagram, topology:AwsTopology, subjects:Subjects) {
  const children = new Map<string, AwsBoundary[]>();
  const placements = new Map<string, AwsPlacement[]>();
  const placed=new Map(topology.placements.map(item=>[item.nodeId,item]));
  for(const b of topology.boundaries) if(b.parentId) children.set(b.parentId,[...(children.get(b.parentId)??[]),b]);
  for(const p of topology.placements) placements.set(p.boundaryId,[...(placements.get(p.boundaryId)??[]),p]);
  const accountSupport = new Map<string, AwsPlacement[]>();
  for (const account of topology.boundaries.filter(boundary => boundary.kind === "account")) {
    const panels = (children.get(account.id) || []).filter(item => item.kind === "region")
      .flatMap(region => (children.get(region.id) || []).filter(item => item.kind === "regional"));
    if (panels.length !== 1) continue;
    const entries = [account, ...(children.get(account.id) || []).filter(item => item.kind === "global")]
      .flatMap(item => placements.get(item.id) || [])
      .filter(entry => ["iam", "budgets"].includes(subjects[entry.nodeId]?.key || ""));
    if (entries.length) accountSupport.set(panels[0].id, entries);
  }
  const accountWide = new Set([...accountSupport.values()].flatMap(items => items.map(entry => entry.nodeId)));
  const regionSupport = new Map<string, AwsPlacement[]>();
  for (const region of topology.boundaries.filter(boundary => boundary.kind === "region")) {
    const regional = (children.get(region.id) || []).filter(item => item.kind === "regional");
    if (regional.length !== 1) continue;
    const vpcs = new Set((children.get(region.id) || []).filter(item => item.kind === "vpc").map(item => item.id));
    const entries = (placements.get(region.id) || []).filter(entry => /\b(?:ACM|Certificate Manager)\b/i.test(subjects[entry.nodeId]?.label || "") &&
      graph.edges.some(edge => {
        const lb = placed.get(edge.to);
        return edge.from === entry.nodeId && /\b(?:certificate|TLS)\b/i.test(edge.label) && lb?.resourceIcon === "application-load-balancer" && vpcs.has(lb.boundaryId);
      }));
    if (entries.length) regionSupport.set(regional[0].id, entries);
  }
  return {accountSupport,regionSupport,accountWide};
}

export function awsActorLane(subject:AwsDiagramSubject|undefined,label:string) {
  return /^(?:(?:Existing|External) )?Bitbucket\b/i.test(label) ? "CI/CD" :
    /\bIAM Identity Center\b/i.test(label) ? "Engineers" :
    subject?.actor || /^(?:(?:Existing|External) )?(?:Amazon )?Route ?53\b/i.test(label) ? "Clients" : "";
}

/** A single subnet is the visible home of a single-subnet attachment.
 * This projection leaves the saved VPC placement and attachment intact. */
export function awsCanvasPlacement(placement: AwsPlacement): AwsPlacement {
  if (placement.spans.length !== 1 || placement.resourceIcon === "gateway-endpoint" ||
      placement.resourceIcon === "application-load-balancer") return placement;
  return { ...placement, boundaryId: placement.spans[0], spans: [] };
}

export function awsCanvasFrames(graph:ArchitectureDiagram,topology:AwsTopology,subjects:Subjects, version?:number,
  direction?:"LR"|"TB") {
  const traffic = version === 4 || (version === 5 || version === 6 || version === 7 || version === 8 || version === 9) && direction === "LR";
  const clients = traffic ? collaborationTraffic(graph,topology,version === 9) : undefined;
  if (traffic) topology = trafficTopology(graph,topology);
  const frames:Record<string,string|null>=Object.fromEntries(topology.boundaries.map(b=>["frame:"+b.id,b.parentId?"frame:"+b.parentId:null]));
  const placements = topology.placements.map(awsCanvasPlacement);
  const homes=new Map(placements.map(p=>[p.nodeId,"frame:"+p.boundaryId]));
  const accounts=topology.boundaries.filter(b=>b.kind==="account"&&b.parentId===null);
  if(accounts.length>1){
    frames["frame:synthetic:aws_cloud"]=null;
    for(const a of accounts)frames["frame:"+a.id]="frame:synthetic:aws_cloud";
  }
  const {accountSupport,regionSupport}=awsRegionalCanvasGroups(graph,topology,subjects);
  for(const group of [accountSupport,regionSupport]){
    for(const [id,items] of group) for(const p of items) homes.set(p.nodeId,"frame:"+id);
  }
  for(const flow of awsWebsiteFlows(graph,topology,subjects)) {
    const website="frame:synthetic:website_"+flow.nodeId,origins="frame:synthetic:origins_"+flow.nodeId;
    frames[website]=flow.accountId?"frame:"+flow.accountId:null;
    frames[origins]=website;
    homes.set(flow.nodeId,website);
    if(flow.rewriteId) homes.set(flow.rewriteId,website);
    for(const id of flow.origins)homes.set(id,origins);
  }
  for(const b of topology.boundaries) {
    const localPlacements=placements.filter(p=>p.boundaryId===b.id);
    if(b.kind==="subnet"){
      const tasks=localPlacements.filter(p=>p.resourceIcon==="ecs-task");
      if(tasks.length>=2) {
        const group="frame:synthetic:compute_"+b.id;
        frames[group]="frame:"+b.id;
        for(const task of tasks)homes.set(task.nodeId,group);
      }
    }
    if(b.kind==="external"){
      for(const p of localPlacements){
        if (clients && (p.nodeId===clients.a || p.nodeId===clients.b)) {
          const group="frame:synthetic:client_"+p.nodeId;
          frames[group]="frame:"+b.id;
          homes.set(p.nodeId,group);
          continue;
        }
        const lane=awsActorLane(subjects[p.nodeId],subjects[p.nodeId]?.label??"");
        if(!lane)continue;
        const group="frame:synthetic:"+b.id+"_"+["Clients","Engineers","CI/CD"].indexOf(lane);
        frames[group]="frame:"+b.id;
        homes.set(p.nodeId,group);
      }
    }
  }
  for (const node of topology.presentation?.nodes ?? []) {
    if (!node.workflow || node.kind !== "decision") continue;
    const decision = placements.find(placement => placement.nodeId === node.nodeId);
    const workflow = placements.find(placement => placement.nodeId === node.workflow);
    if (!decision || !workflow || decision.boundaryId !== workflow.boundaryId ||
        !topology.presentation?.flows.some(flow => flow.to === node.nodeId || flow.from === node.nodeId)) continue;
    const parent = "frame:" + workflow.boundaryId;
    const group = "frame:synthetic:workflow_" + node.workflow;
    frames[group] = parent;
    homes.set(node.nodeId, group);
    homes.set(node.workflow, group);
  }
  return {frames,homes};
}

const shareName = (value: string) => value.toLowerCase()
  .replace(/^(?:(?:existing|external|shared) +)+/, "")
  .replace(/[^a-z0-9]+/g, " ").trim();

/** Bind external endpoints to the reviewed publication while preserving the
 * original node and edge identifiers. A legacy name requires a single match. */
export function awsSharedReferences(
  graph: ArchitectureDiagram, topology: AwsTopology, context?: EnterpriseContext, matchLegacyName = false,
) {
  const hints = topology.presentation?.references ?? [];
  const scopes = new Map(topology.boundaries.map(frame => [frame.id, frame.kind]));
  const external = new Set(topology.placements.filter(placement =>
    scopes.get(placement.boundaryId) === "external").map(p => p.nodeId));
  const owns = (id: string) => context?.ownedAccountIds.includes(context.placements[id] ?? "");
  const eligible = (id: string) => context?.placements[id] === "external" && external.has(id) &&
    graph.edges.some(edge => edge.from === id && owns(edge.to) || edge.to === id && owns(edge.from));
  const dependencies = context?.dependencies ?? [];
  const active = dependencies.filter(dep => dep.adopted && dep.publication && !dep.publication.withdrawn);
  return dependencies.map(dependency => {
    const publication = dependency.publication;
    const name = publication?.definition.name || context?.rules.find(rule =>
      rule.capabilityId === dependency.capabilityId)?.name || "Shared capability";
    const explicit = hints.filter(link => link.capabilityId === dependency.capabilityId);
    const candidates = explicit.filter(link => eligible(link.nodeId));
    const suffix = / (?:account|capability|vault|destination|findings|log destination|logical destination)$/;
    const matches = (label: string, title: string) => label === title || label.replace(suffix, "") === title;
    const inferred = matchLegacyName && publication && !explicit.length
      ? graph.nodes.filter(node => eligible(node.id) && !hints.some(hint => hint.nodeId === node.id) &&
          matches(shareName(node.label), shareName(name)) &&
          !active.some(other => other.capabilityId !== dependency.capabilityId &&
            matches(shareName(node.label), shareName(other.publication!.definition.name))))
      : [];
    const binding = !active.includes(dependency) ? undefined :
      candidates.length === 1 ? candidates[0] : inferred.length === 1
        ? { nodeId: inferred[0].id, providerServiceId: null } : undefined;
    const endpoint = publication?.endpoints?.find(item => item.nodeId === binding?.providerServiceId);
    return {
      id: binding?.nodeId ?? enterpriseReferenceNodeId(dependency.capabilityId),
      capabilityId: dependency.capabilityId,
      name,
      provider: publication?.providerAccounts.map(account => account.name).join(", ") || "Providing account unresolved",
      bound: Boolean(binding),
      endpoint: endpoint?.label,
      status: binding ? endpoint ? `Planned link · v${publication!.version}` :
        matchLegacyName ? `v${publication!.version} · Endpoint to confirm` : "Provider endpoint to confirm" :
        dependency.adopted ? `Publication v${publication?.version}` : "Expected dependency",
    };
  });
}
