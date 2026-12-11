import type { AwsTopology } from "./aws-topology.ts";
import type { ArchitectureDiagram } from "./infrastructure/diagrams.ts";

const privateApp = "private-app";

function services(graph: ArchitectureDiagram, topology: AwsTopology) {
  // Prefer the canonical service icon over inference from a note about a peer.
  const byIcon = (icon: string) => {
    const matches = graph.nodes.filter(node => node.icon === icon);
    return matches.length === 1 ? matches[0].id : undefined;
  };
  const placements = new Map(topology.placements.map(placement => [placement.nodeId, placement]));
  const boundaries = new Map(topology.boundaries.map(boundary => [boundary.id, boundary]));
  const scope = (id: string) => boundaries.get(placements.get(id)?.boundaryId ?? "");
  const region = (id: string) => {
    const boundary = scope(id);
    return boundary?.kind === "region" ? boundary.id : boundary?.kind === "regional" ? boundary.parentId : undefined;
  };
  const links = (from: string, to: string) => graph.edges.filter(edge => edge.from === from && edge.to === to).length;
  return { byIcon, placements, boundaries, scope, region, links };
}

export function collaborationTraffic(graph: ArchitectureDiagram, topology: AwsTopology, includeTableResponse = false) {
  const { byIcon, scope, region, links } = services(graph, topology);
  const identity = byIcon("cognito"), api = byIcon("appsync"), resolver = byIcon("lambda");
  const table = byIcon("dynamodb"), bucket = byIcon("s3");
  if (!identity || !api || !resolver || !table || !bucket || graph.nodes.length !== 7 || !topology.presentation) return;
  const home = region(api);
  if (!home || [identity, api, resolver, table, bucket].some(id => scope(id)?.id !== home)) return;
  const clients = graph.nodes.filter(node => scope(node.id)?.kind === "external" &&
    topology.presentation?.nodes.some(display => display.nodeId === node.id && display.kind === "person"));
  if (clients.length !== 2) return;
  const a = clients.find(node => links(node.id, bucket))?.id;
  const b = clients.find(node => node.id !== a)?.id;
  if (!a || !b) return;
  const pairs = [[a, identity, 1], [identity, a, 1], [b, identity, 1], [identity, b, 1],
    [a, api, 3], [api, a, 3], [b, api, 2], [api, b, 2], [api, resolver, 3], [resolver, api, 2],
    [resolver, table, 2], [table, resolver, includeTableResponse ? 1 : 0], [a, bucket, 1]] as const;
  if (pairs.some(([from,to,capacity]) => links(from,to) > capacity) ||
      pairs.reduce((count,[from,to]) => count + links(from,to),0) !== graph.edges.length ||
      ![a,b].every(id => links(id,api) && links(id,identity)) ||
      !links(api,resolver) || !links(resolver,table)) return;
  return { a, b, identity, api, resolver, table, bucket, region: home };
}

export function splitBatchTraffic(graph: ArchitectureDiagram, topology: AwsTopology, includeRegionalBucket = false) {
  const { byIcon, scope, region, links, placements, boundaries } = services(graph, topology);
  const api = byIcon("api-gateway"), workflow = byIcon("step-functions"), lookup = byIcon("lambda");
  const queue = byIcon("batch"), worker = byIcon("ec2"), logs = byIcon("cloudwatch");
  if (!api || !workflow || !lookup || !queue || !worker || !logs || !topology.presentation) return;
  const home = region(api);
  const vpc = scope(worker);
  const subnets = placements.get(worker)?.spans ?? [];
  if (!home || vpc?.kind !== "vpc" || vpc.parentId !== home || subnets.length !== 2 ||
      topology.boundaries.filter(boundary => boundary.kind === "vpc").length !== 1 ||
      subnets.some(id => boundaries.get(id)?.tier !== privateApp) ||
      [workflow, lookup, queue, logs].some(id => region(id) !== home) ||
      !links(api,workflow) || !links(api,lookup) || !links(lookup,workflow) || !links(workflow,queue) || !links(queue,worker)) return;
  const actor = graph.nodes.find(node => scope(node.id)?.kind === "external" && links(node.id,api) === 2 && links(api,node.id) === 2)?.id;
  if (!actor) return;
  const storage = graph.nodes.filter(node => node.icon === "s3" && region(node.id) === home);
  const result = storage.find(node => links(actor,node.id) || links(lookup,node.id))?.id;
  const source = storage.find(node => node.id !== result)?.id;
  const images = graph.nodes.find(node => node.icon === "elastic-container-registry" && region(node.id) === home)?.id;
  const common = { actor, api, workflow, lookup, queue, worker, logs, vpc: vpc.id, images, region: home };
  if (storage.length === 2 && result && source) return { ...common, result, source, gateway: undefined };
  if (!includeRegionalBucket || storage.length !== 1) return;
  const bucket = storage[0].id;
  const gateways = topology.placements.filter(entry => entry.boundaryId === vpc.id &&
    entry.resourceIcon === "gateway-endpoint" && links(worker, entry.nodeId) === 1 && links(entry.nodeId, bucket) === 1);
  if (gateways.length === 1) return { ...common, result: bucket, source: bucket, gateway: gateways[0].nodeId };
}

// Regional service groups are presentational. The split Batch layout places
// their services beside their callers, within the same account and Region.
export function trafficTopology(graph: ArchitectureDiagram, topology: AwsTopology) {
  const batch = splitBatchTraffic(graph, topology);
  if (!batch) return topology;
  const groups = new Set(topology.boundaries
    .filter(boundary => boundary.kind === "regional" && boundary.parentId === batch.region)
    .map(boundary => boundary.id));
  if (!groups.size) return topology;
  return {
    ...topology,
    boundaries: topology.boundaries.filter(boundary => !groups.has(boundary.id)),
    placements: topology.placements.map(placement => groups.has(placement.boundaryId)
      ? { ...placement, boundaryId: batch.region } : placement),
  };
}
