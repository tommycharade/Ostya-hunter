import type { ELK } from "elkjs/lib/elk-api";
import type { Positions } from "./elk-layered.ts";
import { awsOrderFlow, orderFlowCaption, orderFlowLayout, orderFlowRoutes } from "../../shared/aws-order-flow.ts";
import type { AwsOrderFlow } from "../../shared/aws-order-flow.ts";
import { canonicalLayoutIdentity } from "../../shared/diagram-layout-identity.ts";
import type { LayoutVariant } from "../../shared/diagram-layout.ts";
import type { ArchitectureDiagram } from "../../shared/infrastructure/diagrams.ts";
import type { ArchitectDesign } from "../../shared/architecture.ts";
import { awsTopologyIssues, awsTopologySchema, isReservedAwsSubnet, reviewAwsTopology } from "../../shared/aws-topology.ts";
import type { AwsBoundary, AwsFlow, AwsPlacement, AwsTopology } from "../../shared/aws-topology.ts";
import type { EnterpriseContext } from "../../shared/enterprise.ts";
import pack from "../assets/official-cloud-icons/aws-topology-icons.json" with { type: "json" };
import bitbucket from "../assets/official-cloud-icons/bitbucket-mark.json" with { type: "json" };
import { officialIcon } from "./official-cloud-icons.ts";
import { awsActorLane, awsCanvasFrames, awsCanvasPlacement, awsCanvasSubjects, awsFlowColours, awsFlowKind, awsPrimaryNetworkEdges, awsHasPeerZones, awsRegionalCanvasGroups, awsWorkloadRegion, awsOptionalOperations, awsRegionalS3Paths, awsSharedReferences, awsWebsiteFlows } from "../../shared/aws-topology-presentation.ts";
import type { AwsDiagramSubject } from "../../shared/aws-topology-presentation.ts";
import { rankedFlowPositions } from "./aws-flow-layout.ts";
import { topologyRouter } from "./aws-topology-routing.ts";
import { awsZoneDividers, joinedAwsZoneOutline, joinAwsZoneColumns } from "./aws-zone-columns.ts";
import type { AwsZoneColumn } from "./aws-zone-columns.ts";
import { collaborationTraffic, splitBatchTraffic, trafficTopology } from "../../shared/aws-topology-traffic.ts";
import { clearPositionedRoutes, collaborationConnections, splitBatchConnections } from "./aws-topology-traffic.ts";
import type { CollaborationTraffic, SplitBatchTraffic } from "./aws-topology-traffic.ts";
import type { Box, Point, RoutePorts } from "./aws-topology-routing.ts";
import type { RenderedDiagram } from "./mermaid-renderer.ts";
import { clarityPenalty, firstCrossingPair, measureDiagramClarity } from "./diagram-clarity.ts";

const prefix = "aws-topology:";
const pairedRequestRendererVersion = 3;
const trafficRendererVersion = 4;
const subnetOverlayRendererVersion = 5;
const adjacentZonesRendererVersion = 6;
const alignedSubnetRendererVersion = 7;
const regionalS3RendererVersion = 8;
const flowPlacementRendererVersion = 9;
const orderFlowRendererVersion = 10;
const hasAlignedSubnetHeaders = (version: Settings["rendererVersion"]) =>
  version === alignedSubnetRendererVersion || version === regionalS3RendererVersion || version === flowPlacementRendererVersion;
const hasAdjacentZones = (version: Settings["rendererVersion"]) =>
  version === adjacentZonesRendererVersion || hasAlignedSubnetHeaders(version);
const hasSubnetOverlays = (version: Settings["rendererVersion"]) =>
  version === subnetOverlayRendererVersion || hasAdjacentZones(version);
const frameTitleInset = 38;
type Settings = Pick<LayoutVariant, "direction" | "spacing"> & {
  rendererVersion?: LayoutVariant["rendererVersion"];
};
type Input = Settings & {
  workload?: boolean;
  graph: ArchitectureDiagram;
  topology: AwsTopology;
  subjects: Record<string, AwsDiagramSubject>;
  icons: Record<string, string>;
  s3Buckets?: string[];
  references: ReturnType<typeof awsSharedReferences>;
};
type DrawingBoundary = Omit<AwsBoundary, "kind"> & { kind: AwsBoundary["kind"] | "cloud" | "flow" | "origins" | "compute" | "actors" | "shared" | "subnet-span" | "workflow" };
type Frame = Box & AwsZoneColumn & {
  boundary: DrawingBoundary;
  workload?: boolean;
  notes?: string[];
  elkHeading?: { left: number; lines: string[]; size: number };
  detachedSpan?: boolean;
  cloudHeader?: boolean;
  attached?: { nodes: readonly string[]; side: "left" | "right" };
  subnetSpan?: { subnetIds: string[]; nodeIds: string[]; description: string };
};
type CardMode = "service" | "task" | "actor" | "attachment" | "companion" | "reference";
type Card = Box & { workload?: boolean; iconSize?: number; mode: CardMode; id: string; title: string; headings: string[]; status: string[]; icon?: string };
type Layout = { width: number; height: number; frames: Frame[]; cards: Card[] };
const ink = "#182638", muted = "#42536a";
const cardWidth = 144, edgeWidth = 146, headingHeight = 33, padding = 12;
const captionSize = 14, captionLine = 17;
const iconSize = 44;
const iconTop = 4;
const tierOrder = ["public", "private-app", "private-data", "other"] as const;

export function awsTopologyDiagramSources(
  design: ArchitectDesign | undefined,
  enterprise: EnterpriseContext | undefined,
  variants: readonly Settings[],
) {
  if (!design?.awsTopology) return null;
  const checked = awsTopologySchema.safeParse(design.awsTopology);
  if (!checked.success || awsTopologyIssues(checked.data, design.graph).length) return null;
  const topology = enterprise ? reviewAwsTopology(checked.data, enterprise).topology : checked.data;
  const icons: Record<string, string> = {};
  for (const binding of design.customServiceBindings || []) {
    const snapshot = design.customServiceSnapshots?.find(item => item.id === binding.serviceId);
    if (snapshot) icons[binding.nodeId] = snapshot.iconDataUrl;
  }
  const subjects = awsCanvasSubjects(design, topology);
  const references = awsSharedReferences(design.graph, topology, enterprise);
  const linkedReferences = awsSharedReferences(design.graph, topology, enterprise, true);
  const canRank = !topology.boundaries.some(boundary => boundary.kind === "vpc") &&
    design.graph.nodes.length <= 24 && (topology.presentation?.flows.filter(flow => flow.required).length ?? 0) >= 4;
  const originPath = topology.presentation?.flows.some(flow =>
    flow.required && subjects[flow.from]?.key === "cloudfront" && subjects[flow.to]?.key === "s3");
  const workloadTopology = awsWorkloadRegion(topology);
  const regionalBatch = splitBatchTraffic(design.graph, workloadTopology, true)?.gateway;
  const order = !references.length && awsOrderFlow(design.graph, workloadTopology);
  const currentLayout = canRank || originPath || regionalBatch || linkedReferences.some(ref => ref.bound);
  const s3Buckets = design.awsTechnicalFacts?.s3Origins.filter(origin => origin.endpoint === "bucket-rest").map(origin => origin.to) ?? [];
  const regionalS3 = awsRegionalS3Paths(design.graph, topology, subjects).size > 0;
  return variants.map(({ direction, spacing, rendererVersion }) => {
    const input: Input = { direction, spacing, topology, graph: design.graph, subjects, icons, references, s3Buckets };
    // Keep the renderer used by layouts with saved geometry.
    const adjacent = rendererVersion === undefined && (awsHasPeerZones(topology) ||
      awsPrimaryNetworkEdges(design.graph, topology, subjects).size);
    if (order && (rendererVersion === orderFlowRendererVersion || rendererVersion === undefined)) {
      input.rendererVersion = orderFlowRendererVersion;
      input.topology = workloadTopology;
    } else if (rendererVersion === flowPlacementRendererVersion || rendererVersion === undefined && currentLayout) {
      input.rendererVersion = flowPlacementRendererVersion;
      input.references = linkedReferences;
      input.topology = workloadTopology;
    } else if (rendererVersion === regionalS3RendererVersion || rendererVersion === undefined && regionalS3)
      input.rendererVersion = regionalS3RendererVersion;
    else if (rendererVersion === alignedSubnetRendererVersion || rendererVersion === undefined &&
        topology.boundaries.some(boundary => boundary.kind === "subnet"))
      input.rendererVersion = alignedSubnetRendererVersion;
    else if (rendererVersion === adjacentZonesRendererVersion || adjacent)
      input.rendererVersion = adjacentZonesRendererVersion;
    else if (rendererVersion === subnetOverlayRendererVersion && pairedVpc(topology, true))
      input.rendererVersion = subnetOverlayRendererVersion;
    else if (direction === "LR" && (rendererVersion === undefined || rendererVersion === trafficRendererVersion) &&
        (collaborationTraffic(design.graph, topology) || splitBatchTraffic(design.graph, topology)))
      input.rendererVersion = trafficRendererVersion;
    else if (rendererVersion !== 2 && pairedRequestLanes(input)) input.rendererVersion = pairedRequestRendererVersion;
    return prefix + JSON.stringify(input);
  });
}

export function awsLayoutManifest(source:string) {
  if (!source.startsWith(prefix)) return;
  const input:Input=JSON.parse(source.slice(prefix.length));
  const identity=canonicalLayoutIdentity({graph:input.graph,awsTopology:input.topology} as ArchitectDesign);
  for (const ref of input.references) {
    const node = identity.nodes.find(item => item.key === ref.id);
    if (node) node.fixed = true;
    else identity.nodes.push({key:ref.id,title:ref.name,fixed:true});
  }
  const {frames,homes}=awsCanvasFrames(input.graph,input.topology,input.subjects,input.rendererVersion,input.direction);
  const order = input.rendererVersion === orderFlowRendererVersion && awsOrderFlow(input.graph, input.topology);
  const directHomes = new Map(input.topology.placements.map(placement => [placement.nodeId, "frame:" + placement.boundaryId]));
  for(const node of identity.nodes) node.frame=order ? directHomes.get(node.key) : homes.get(node.key);
  const variant:LayoutVariant={rendererId:"aws-topology",rendererVersion:input.rendererVersion ?? 2,direction:input.direction,spacing:input.spacing};
  return {identity,frames,variant};
}

// A shared lane needs one unambiguous subnet for each placement on each side.
function pairedVpc(topology: AwsTopology, allPeerPairs = false) {
  const networks = topology.boundaries.filter(boundary => boundary.kind === "vpc");
  const network = networks.length === 1 ? networks[0] : undefined;
  if (!network) return;
  const zones = topology.boundaries.filter(boundary => boundary.parentId === network.id && boundary.kind === "az");
  if (zones.length !== 2) return;
  const subnets = topology.boundaries.filter(boundary => zones.some(zone => zone.id === boundary.parentId));
  if (zones.some(zone => tierOrder.some(tier => subnets.filter(subnet => subnet.parentId === zone.id && subnet.tier === tier).length > 1))) return;
  const shared = topology.placements.filter(entry => entry.boundaryId === network.id && entry.spans.length > 1);
  const app = shared.filter(entry => subnets.some(subnet => subnet.id === entry.spans[0] && subnet.tier === "private-app"));
  const listener = app.some(entry => entry.resourceIcon === "application-load-balancer");
  const compatible = topology.presentation || allPeerPairs && !listener ? shared.length > 0 :
    app.length >= 2 && listener;
  if (!compatible || !shared.every(entry => {
        const pair = entry.spans.map(id => subnets.find(subnet => subnet.id === id));
        return pair.length === 2 && pair[0]?.tier && pair[0].tier !== "other" &&
          pair[0].tier === pair[1]?.tier && pair[0].parentId !== pair[1].parentId;
      })) return;
  return network.id;
}

type RequestLanes = {
  region: string;
  actor: string;
  spine: string[];
  dispatch: string;
  workerPeers: string[];
  flowPorts: Map<number, RoutePorts>;
};

// Two journeys can share an API and workflow while remaining distinct routes.
// Use typed flows and real placements so saved graph edges stay independently editable.
function pairedRequestLanes(input: Input): RequestLanes | undefined {
  const { topology, graph } = input;
  if (input.direction !== "LR" || graph.nodes.length > 32) return;
  const vpc = pairedVpc(topology);
  const boundaries = new Map(topology.boundaries.map(boundary => [boundary.id, boundary]));
  const region = vpc && boundaries.get(vpc)?.parentId;
  if (!region) return;
  const scopes = new Map(topology.placements.map(placement => [placement.nodeId, placement.boundaryId]));
  const external = (id: string) => boundaries.get(scopes.get(id) ?? "")?.kind === "external";
  const spanning = new Set(topology.placements.filter(placement =>
    placement.boundaryId === vpc && placement.spans.length > 1 &&
    placement.spans.every(subnet => boundaries.get(subnet)?.tier === "private-app")).map(placement => placement.nodeId));
  const required = topology.presentation?.flows.filter(flow => flow.required) ?? [];
  const requests = new Map<string, AwsFlow[]>();
  for (const flow of required) {
    if (flow.role !== "request" || scopes.get(flow.to) !== region) continue;
    const key = flow.from + "/" + flow.to;
    requests.set(key, [...requests.get(key) ?? [], flow]);
  }
  const parallel = [...requests.values()].filter(pair => pair.length === 2 && pair[0].journey !== pair[1].journey);
  const nat = new Set(topology.placements.filter(entry => entry.resourceIcon === "nat-gateway").map(entry => entry.nodeId));
  const zoneOrder = topology.boundaries.filter(boundary => boundary.kind === "az" && boundary.parentId === vpc)
    .map(boundary => boundary.id);
  const zoneIndex = (id: string) => zoneOrder.indexOf(boundaries.get(scopes.get(id) ?? "")?.parentId ?? "");
  for (const pair of parallel) {
    const [{ from: actor, to: entry }] = pair;
    if (!external(actor) || !input.subjects[actor]?.actor) continue;
    const sameJourney = (flow: AwsFlow) => pair.some(request => request.journey === flow.journey);
    const returns = required.filter(flow => flow.role === "response" && flow.from === entry && flow.to === actor && sameJourney(flow));
    if (returns.length !== 2 || returns[0].journey === returns[1].journey) continue;
    const spine = [entry];
    const forward = [...pair];
    while (spine.length < 4) {
      const links = parallel.filter(next => next[0].from === spine.at(-1) && !spine.includes(next[0].to) && next.every(sameJourney));
      if (links.length !== 1) break;
      spine.push(links[0][0].to);
      forward.push(...links[0]);
    }
    if (spine.length < 2) continue;
    const terminal = spine.at(-1)!;
    const dispatch = required.find(flow => flow.from === terminal && scopes.get(flow.to) === region && !spine.includes(flow.to) &&
      required.some(next => next.from === flow.to && spanning.has(next.to)));
    if (!dispatch) continue;
    const schedule = required.find(flow => flow.from === dispatch.to && spanning.has(flow.to))!;
    const starts = required.find(flow => flow.from === schedule.to && flow.to !== schedule.to && spanning.has(flow.to));
    const worker = starts?.to ?? schedule.to;
    // Put data destinations below compute. A peer forwarding beyond the
    // account goes first so delivery can leave the account at its left edge.
    const data = required.filter(flow => flow.from === worker && scopes.get(flow.to) === region && !spine.includes(flow.to) && flow.to !== dispatch.to)
      .sort((a, b) => Number(required.some(flow => flow.from === b.to && external(flow.to))) -
        Number(required.some(flow => flow.from === a.to && external(flow.to))));
    const track = (flow: AwsFlow) => flow.journey === pair[0].journey ? -15 : 15;
    const flowPorts = new Map<number, RoutePorts>();
    for (const flow of forward) flowPorts.set(flow.edgeIndex, {
      source: { side: "right", offset: track(flow) }, target: { side: "left", offset: track(flow) },
    });
    for (const flow of returns) flowPorts.set(flow.edgeIndex, {
      source: { side: "bottom", offset: track(flow) }, target: { side: "bottom", offset: -track(flow) },
    });
    flowPorts.set(dispatch.edgeIndex, { source: { side: "bottom" }, target: { side: "top" } });
    flowPorts.set(schedule.edgeIndex, { source: { side: "bottom" }, target: { side: "left" } });
    if (starts) flowPorts.set(starts.edgeIndex, { source: { side: "right" }, target: { side: "left" } });
    const completion = required.find(flow => flow.role === "response" && flow.to === terminal &&
      scopes.get(flow.from) === region && !spine.includes(flow.from));
    if (completion) {
      flowPorts.set(completion.edgeIndex, { source: { side: "top" }, target: { side: "right" } });
      const event = required.find(flow => flow.from === dispatch.to && flow.to === completion.from);
      if (event) flowPorts.set(event.edgeIndex, { source: { side: "right" }, target: { side: "left" } });
    }
    const egress = required.filter(flow => flow.from === worker && flow.role === "egress" && nat.has(flow.to))
      .sort((a, b) => zoneIndex(a.to) - zoneIndex(b.to));
    egress.forEach((flow, index) => {
      const offset = egress.length === 2 ? (index ? 15 : -15) : undefined;
      flowPorts.set(flow.edgeIndex, { source: { side: "top", offset }, target: { side: "bottom" } });
      const internet = required.find(link => link.from === flow.to && link.role === "egress" &&
        topology.placements.some(entry => entry.nodeId === link.to && entry.resourceIcon === "internet-gateway"));
      if (internet) flowPorts.set(internet.edgeIndex, {
        source: { side: zoneIndex(flow.to) === 1 ? "left" : "right" }, target: { side: "bottom", offset },
      });
    });
    data.forEach((flow, index) => {
      flowPorts.set(flow.edgeIndex, {
        source: { side: "bottom", offset: data.length === 3 ? (index - 1) * 15 : undefined },
        target: { side: index === 0 ? "right" : "top" },
      });
    });
    return { region, actor, spine, dispatch: dispatch.to, flowPorts, workerPeers: [...new Set(data.map(flow => flow.to))] };
  }
}

function widthOf(text: string, size: number) {
  return [...text].reduce((width, char) => width + size * (
    /[ .,:;!'ilI|]/.test(char) ? .29 : /[MW@mw]/.test(char) ? .82 : /[A-Z]/.test(char) ? .63 : .55
  ), 0);
}

function wrap(text: string, width: number, size: number, limit: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.trim().split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (widthOf(next, size) <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    while (widthOf(line, size) > width) {
      let count = 1;
      while (widthOf(line.slice(0, count + 1), size) <= width && count < line.length) count++;
      lines.push(line.slice(0, count));
      line = line.slice(count);
    }
  }
  if (line) lines.push(line);
  if (lines.length <= limit) return lines;
  const result = lines.slice(0, limit);
  while (widthOf(result[limit - 1] + "…", size) > width) result[limit - 1] = result[limit - 1].slice(0, -1);
  result[limit - 1] += "…";
  return result;
}

function empty(): Layout {
  return { width: 0, height: 0, frames: [], cards: [] };
}
function shift<T extends Box>(box: T, x: number, y: number): T {
  return { ...box, x: box.x + x, y: box.y + y };
}
function at(items: { layout: Layout; x: number; y: number }[]): Layout {
  return {
    width: Math.max(0, ...items.map(({ layout, x }) => x + layout.width)),
    height: Math.max(0, ...items.map(({ layout, y }) => y + layout.height)),
    frames: items.flatMap(({ layout, x, y }) => layout.frames.map(frame => shift(frame, x, y))),
    cards: items.flatMap(({ layout, x, y }) => layout.cards.map(card => shift(card, x, y))),
  };
}
function stack(items: Layout[], gap: number, horizontal = false): Layout {
  let offset = 0;
  return at(items.filter(item => item.width && item.height).map(layout => {
    const item = { layout, x: horizontal ? offset : 0, y: horizontal ? 0 : offset };
    offset += (horizontal ? layout.width : layout.height) + gap;
    return item;
  }));
}
function framed(boundary: DrawingBoundary, content: Layout, width = 0, height = 0, notes: string[] = []): Layout {
  const body = at([{ layout: content, x: padding, y: headingHeight }]);
  const frameWidth = Math.max(body.width + padding, width, widthOf(boundary.label, 16) + 2 * padding + 24);
  const lines = notes.flatMap(note => wrap(note, frameWidth - padding * 2, 12.5, Infinity));
  const box = {
    x: 0, y: 0,
    width: frameWidth,
    height: Math.max(body.height + padding + (lines.length ? 16 + lines.length * 15 : 0), height, headingHeight + 38),
  };
  return { ...box, frames: [{ ...box, boundary, notes: lines }, ...body.frames], cards: body.cards };
}
function cardLayout(id: string, title: string, icon: string | undefined, mode: CardMode, width: number, detail?: string, size = iconSize): Layout {
  const headings = wrap(title, width - 12, 15, Infinity);
  const status = detail ? wrap(detail, width - 12, 13, Infinity) : [];
  const height = 10 + (icon ? size + 7 : 0) + (headings.length + status.length) * 17;
  return { width, height, frames: [], cards: [{ id, title, headings, status, mode, icon, iconSize: size, x: 0, y: 0, width, height }] };
}

const artwork = (name: keyof typeof pack.icons) => "data:image/png;base64," + pack.icons[name].png;
const decisionIcon = "data:image/svg+xml;base64," + btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 44"><path d="M22 3 41 22 22 41 3 22Z" fill="#fff4df" stroke="#956017" stroke-width="2"/><path d="M22 29v-7m0 0-7-7m7 7 7-7" fill="none" stroke="#956017" stroke-width="2"/></svg>',
);

type Traffic = { kind:"collaboration"; routes:CollaborationTraffic } | { kind:"split-batch"; routes:SplitBatchTraffic };
type RegionalPlacement = { ranked?: boolean; clearance?: number; order?: "graph" | "shortest"; firstEdge?: number };
const collaborationGrid = {
  gatewayX: 530, gatewayY: 144, regionY: 162, authorY: 63, readerY: 755,
};

function diagramLayout(input: Input, journeyRows: boolean, hasLegend: boolean, requestLanes?: RequestLanes, traffic?: Traffic, placement?: RegionalPlacement, optional?: ReadonlySet<number>, order?: AwsOrderFlow): Layout {
  const gap = input.spacing === "spacious" ? 36 : 28;
  const desktop = input.direction === "LR";
  const externalPeers = new Map<string, number>();
  const { topology, graph, subjects } = input;
  const subnetOverlays = hasSubnetOverlays(input.rendererVersion);
  const pairedNetworkId = pairedVpc(topology, subnetOverlays);
  const s3Buckets = new Set(input.s3Buckets);
  const presentation = topology.presentation;
  const displayNodes = new Map(presentation?.nodes.map(node => [node.nodeId, node]));
  const boundReferences = new Map(input.references.filter(ref => ref.bound).map(ref => [ref.id, ref]));
  const displayFlows = new Map(presentation?.flows.map(flow => [flow.edgeIndex, flow]));
  const supportingEdges = new Set(topology.supportingEdges);
  const primaryNetwork = hasAdjacentZones(input.rendererVersion) ? awsPrimaryNetworkEdges(graph, topology, subjects) : new Set<number>();
  const visiblePathNodes = new Set(graph.edges.flatMap((edge, index) => {
    const hint = displayFlows.get(index);
    const visible = !optional?.has(index) && (hint ? hint.required || !["configuration", "dependency"].includes(hint.role) :
      !["supporting", "dns"].includes(awsFlowKind(edge, subjects, supportingEdges.has(index))));
    return visible || primaryNetwork.has(index) ? [edge.from, edge.to] : [];
  }));
  const boundaries = new Map(topology.boundaries.map(item => [item.id, item]));
  const placements = new Map<string, AwsPlacement[]>(topology.boundaries.map(item => [item.id, []]));
  const placed = new Map(topology.placements.map(item => [item.nodeId, item]));
  const children = new Map<string | null, AwsBoundary[]>();
  const nodes = new Map(graph.nodes.map(item => [item.id, item]));
  const visiblePlacements = topology.placements.map(awsCanvasPlacement);
  const subnetAttachments = new Map<string, string[]>();
  for (const entry of visiblePlacements) {
    placements.get(entry.boundaryId)?.push(entry);
    for (const subnet of entry.spans) {
      const attached = subnetAttachments.get(subnet) || [];
      attached.push(nodes.get(entry.nodeId)!.label);
      subnetAttachments.set(subnet, attached);
    }
  }
  for (const item of topology.boundaries)
    children.set(item.parentId, [...(children.get(item.parentId) || []), item]);
  const websiteFlows = awsWebsiteFlows(graph, topology, subjects);
  const groupedOrigins = new Set(websiteFlows.flatMap(flow => [flow.nodeId, flow.rewriteId, ...flow.origins]));
  const {accountSupport,regionSupport,accountWide}=awsRegionalCanvasGroups(graph,topology,subjects);
  const s3Paths = (input.rendererVersion === regionalS3RendererVersion || input.rendererVersion === flowPlacementRendererVersion) &&
    (traffic?.kind !== "split-batch" || traffic.routes.gateway)
    ? awsRegionalS3Paths(graph, topology, subjects) : undefined;
  const regionalAttached = new Set([...regionSupport.values()].flatMap(items => items.map(entry => entry.nodeId)));
  for (const path of s3Paths?.values() ?? []) {
    regionalAttached.add(path.bucket.nodeId);
    regionalAttached.add(path.endpoint.nodeId);
  }
  function contents(boundary: AwsBoundary) {
    const own = (placements.get(boundary.id) || []).filter(entry => !groupedOrigins.has(entry.nodeId) && !accountWide.has(entry.nodeId) && !regionalAttached.has(entry.nodeId));
    for (const entry of accountSupport.get(boundary.id) || []) {
      const logs = subjects[entry.nodeId]?.key === "iam" ? own.findIndex(item => subjects[item.nodeId]?.key === "cloudwatch") : -1;
      own.splice(logs < 0 ? own.length : logs, 0, entry);
    }
    return [...own, ...(regionSupport.get(boundary.id) || [])];
  }
  const visualGroup = (id: string, kind: DrawingBoundary["kind"], label: string): DrawingBoundary =>
    ({ id, kind, label, parentId: null, tier: null });

  function nodeCard(entry: AwsPlacement, mode: CardMode = "service", width = cardWidth) {
    const node = nodes.get(entry.nodeId)!;
    const subject = subjects[node.id];
    const display = displayNodes.get(node.id);
    const reference = boundReferences.get(node.id);
    if (reference) return cardLayout(node.id, reference.name,
      input.rendererVersion === flowPlacementRendererVersion ? artwork("cloud") : undefined, "reference", Math.max(144, width),
      [reference.endpoint, reference.status].filter(Boolean).join(" · "));
    const title = mode === "task" ? node.label.replace(/^(?:(?:Amazon |AWS )?(?:ECS(?: on)? )?Fargate|(?:Amazon |AWS )?ECS(?: task)?)(?:\s*[·:-]\s*|\s+)/i, "")
      .replace(/^task\s*[:·-]\s*/i, "") : node.label;
    const serviceIcon = node.icon || subject?.key;
    const icon = input.icons[node.id] || (mode === "companion" ? artwork("cloudfront-functions") : entry.resourceIcon ? artwork(entry.resourceIcon) :
      s3Buckets.has(node.id) ? artwork("s3-bucket") : serviceIcon ? officialIcon(serviceIcon) :
      display?.kind === "decision" ? decisionIcon : display?.kind === "device" ? artwork("sensor") :
      subject?.actor || display?.kind === "person" ? artwork("users") :
      mode === "actor" && /^(?:(?:Existing|External) )?Bitbucket\b/i.test(node.label) ? "data:image/svg+xml;base64," + bitbucket.svg : undefined);
    const shortTitle = title.replace(/^(?:Amazon|AWS) /, "")
      .replace(/\bApplication Load Balancer\b/, "ALB")
      .replace(/^Elastic Container Registry$/, "Amazon ECR");
    const titleForCanvas = display?.label || shortTitle || node.label;
    const label = input.rendererVersion === flowPlacementRendererVersion && display?.kind === "decision" &&
      display.workflow && !/\bChoice\b/i.test(titleForCanvas)
      ? titleForCanvas.replace(/\s+(?:outcome|decision)$/i, "") + " Choice" : titleForCanvas;
    const labelWidth = presentation ? Math.max(width, ...label.split(/\s+/).map(word => Math.ceil(widthOf(word, 15)) + 12)) : width;
    const size = traffic?.kind === "collaboration" && traffic.routes.api === node.id ? 72 : iconSize;
    return cardLayout(node.id, label, icon, mode, labelWidth, entry.status === "planned" ? "Planned" : undefined, size);
  }

  if (order) {
    const layout = orderFlowLayout(order, input.direction, input.spacing === "spacious", id => {
      const item = nodeCard(placed.get(id)!).cards[0];
      return item.icon ? item : { ...item, mode: "actor" as const, icon: artwork("users"), height: item.height + iconSize + 7 };
    }, hasLegend);
    return { ...layout, frames: layout.frames.map(({ id, ...frame }) => {
      const boundary = boundaries.get(id)!;
      const cloudHeader = id === order.account;
      return { ...frame, cloudHeader, boundary: cloudHeader ? { ...boundary, label: "AWS Cloud · " + boundary.label } : boundary };
    }) };
  }

  function cardGrid(items: Layout[], columns: number, columnGap = gap, rowGap = columnGap,
    keepAdjacent?: (a: string, b: string) => boolean, keepPairInRow = false) {
    const rows: Layout[] = [];
    let reversed = false;
    let needsReturnGutter = false;
    for (let i = 0; i < items.length;) {
      let end = Math.min(i + columns, items.length);
      if (keepPairInRow && columns > 1 && end < items.length &&
          keepAdjacent?.(items[end - 1].cards[0].id, items[end].cards[0].id)) end--;
      const row = items.slice(i, end);
      // Keep the two ends of a request/result pair near their shared row break.
      reversed = Boolean(i && !reversed && keepAdjacent?.(items[i - 1].cards[0].id, row[0].cards[0].id));
      // Leave a caption lane beside the return route at the outside of the row.
      if (reversed) needsReturnGutter = true;
      const layout = stack(reversed ? row.toReversed() : row, columnGap, true);
      rows.push(reversed ? at([{ layout, x: (columns - row.length) * (row[0].width + columnGap), y: 0 }]) : layout);
      i = end;
    }
    const grid = stack(rows, rowGap);
    return needsReturnGutter ? { ...grid, width: grid.width + 100 } : grid;
  }
  const serviceColumn = (items: AwsPlacement[], width = cardWidth) => stack(items.map(entry => nodeCard(entry, "service", width)), 10);

  function subnetCards(boundary: AwsBoundary, width: number) {
    const items = contents(boundary);
    const tasks = items.filter(item => item.resourceIcon === "ecs-task");
    if (tasks.length < 2) return serviceColumn(items, width - padding * 2);
    const columns = Math.min(tasks.length, 4);
    const taskGap = 18;
    const taskWidth = (width - padding * 4 - (columns - 1) * taskGap) / columns;
    const fargate = tasks.every(entry => {
      const subject = subjects[entry.nodeId];
      return subject?.key === "fargate" || /\bFargate\b/i.test([subject?.label, subject?.role, ...entry.notes].join(" "));
    });
    const shared = tasks[0].notes.filter(note => tasks.every(entry => entry.notes.includes(note)));
    const individual = tasks.map(entry => ({ ...entry, notes: entry.notes.filter(note => !shared.includes(note)) }));
    const group = framed(visualGroup("compute_" + boundary.id, "compute", fargate ? "Amazon ECS on Fargate" : "Amazon ECS tasks"),
      cardGrid(individual.map(entry => nodeCard(entry, "task", taskWidth)), columns, taskGap), width - padding * 2, 0, shared);
    return stack([serviceColumn(items.filter(item => item.resourceIcon !== "ecs-task"), width - padding * 2), group], 10);
  }

  function vpcZones(zones: AwsBoundary[], hasSpan: boolean) {
    const hasThreeTiers = zones.length >= 2 && zones.every(zone =>
      ["public", "private-app", "private-data"].every(tier => (children.get(zone.id) || []).some(subnet => subnet.tier === tier)));
    const wide = hasThreeTiers || hasSpan;
    const subnetWidth = wide ? 418 : 280;
    const minHeights = hasThreeTiers ? [181, 151, 175, 0] : [0, 0, 0, 0];
    const columns = zones.map(zone => {
      const subnets = children.get(zone.id) || [];
      return tierOrder.map((tier, index) => stack(subnets.filter(subnet => subnet.tier === tier).map(subnet => {
        const content = subnetCards(subnet, subnetWidth);
        const attached = subnetAttachments.get(subnet.id);
        const notes = attached?.length ? ["Attachments: " + attached.join(", ")] :
          content.cards.length || isReservedAwsSubnet(subnet) ? [] : ["No resource placement specified"];
        const extra = hasSpan && tier === "private-app" ? 103 : 0;
        const withNotes = framed(subnet, content, subnetWidth, minHeights[index], notes);
        return extra ? framed(subnet, content, subnetWidth, withNotes.height + extra, notes) : withNotes;
      }), 10));
    });
    const heights = tierOrder.map((_, index) => Math.max(0, ...columns.map(column => column[index].height)));
    const zoneResources = zones.map(zone => serviceColumn(contents(zone), subnetWidth));
    const shelfHeight = Math.max(0, ...zoneResources.map(layout => layout.height));
    return stack(zones.map((zone, index) => {
      const rows = columns[index];
      let y = shelfHeight ? shelfHeight + 10 : 0;
      const items = [{ layout: zoneResources[index], x: 0, y: 0 }];
      for (const [row, height] of heights.entries()) {
        if (!height) continue;
        const layout = rows[row];
        const subnets = children.get(zone.id)?.filter(item => item.tier === tierOrder[row]);
        if (subnets?.length === 1 && layout.frames.length) {
          const [frame, ...others] = layout.frames;
          items.push({ layout: { ...layout, height, frames: [{ ...frame, height }, ...others] }, x: 0, y });
        } else items.push({ layout, x: 0, y });
        y += height + 14;
      }
      return framed(zone, { ...at(items), height: Math.max(0, y - 14) }, subnetWidth + 2 * padding);
    }), hasSpan ? 58 : 16, true);
  }

  function network(boundary: AwsBoundary, zones: AwsBoundary[]) {
    const items = contents(boundary);
    const gateways = items.filter(entry => entry.resourceIcon === "internet-gateway");
    const endpoints = items.filter(entry => entry.resourceIcon === "gateway-endpoint");
    const spanning = items.filter(entry => {
      const subnets = entry.spans.map(id => boundaries.get(id));
      return entry.resourceIcon === "application-load-balancer" && subnets.length === 2 &&
        subnets.every(subnet => subnet?.tier === "private-app") &&
        Math.abs(zones.findIndex(zone => zone.id === subnets[0]?.parentId) - zones.findIndex(zone => zone.id === subnets[1]?.parentId)) === 1;
    });
    const alb = spanning.length === 1 ? spanning[0] : undefined;
    const gateway = zones.length && gateways.length === 1 ? gateways[0] : undefined;
    const endpoint = zones.length && endpoints.length === 1 ? endpoints[0] : undefined;
    const shelf = cardGrid(items.filter(entry => entry !== alb && entry !== gateway && entry !== endpoint).map(entry => nodeCard(entry)), 3, 12);
    const zoneLayout = vpcZones(zones, !!alb);
    const gatewayCard = gateway && nodeCard(gateway, "attachment", 118).cards[0];
    const endpointCard = endpoint && nodeCard(endpoint, "attachment", 104).cards[0];
    const iconCenterY = iconTop + iconSize / 2;
    // The VPC gateway straddles the boundary. Leave space for its label below it.
    const headroom = gatewayCard ? Math.max(0, gatewayCard.height - iconCenterY - headingHeight + 16) : 0;
    const content = at([{ layout: stack([shelf, zoneLayout], 14), x: 0, y: headroom }]);
    const boundaryWidth = content.width + 2 * padding + (endpointCard ? endpointCard.width / 2 + 12 : 0);
    const layout = framed(boundary, content, boundaryWidth);
    function attach(card: Card, x: number, y: number) {
      layout.cards.push(shift(card, x - card.width / 2, y - iconCenterY));
    }
    if (gatewayCard) attach(gatewayCard, Math.round(layout.width * .62), 1);
    if (endpointCard) {
      attach(endpointCard, layout.width, headroom + (shelf.height ? shelf.height + 83 : 104));
      layout.width += endpointCard.width / 2;
    }
    if (alb) {
      const [left, right] = layout.frames.filter(frame => alb.spans.includes(frame.boundary.id)).sort((a, b) => a.x - b.x);
      const x = (left.x + left.width + right.x) / 2;
      const noteSpace = Math.max(left.notes?.length || 0, right.notes?.length || 0) * 15;
      const y = left.y + Math.min(left.height, right.height) - 100 - noteSpace;
      attach(nodeCard(alb, "attachment").cards[0], x, y);
    }
    return layout;
  }

  function pairedNetwork(boundary: AwsBoundary, zones: AwsBoundary[]) {
    const items = contents(boundary);
    const routeGap = input.spacing === "spacious" ? 78 : 62;
    const zoneSubnets = zones.map(zone => children.get(zone.id) || []);
    const subnetLabel = (subnet: AwsBoundary) => {
      if (/^Isolated service subnet(?: [A-Z])?$/i.test(subnet.label)) return subnet.label;
      if (presentation && !isReservedAwsSubnet(subnet)) {
        if (subnet.tier === "public") return "Public egress";
        if (subnet.tier === "private-app") return "Private app";
        if (subnet.tier === "private-data") return "Private data";
      }
      return subnet.label.replace(/^Private application subnet(?: [AB])?$/i, "Private app")
      .replace(/^Private (app|data) subnet(?: [AB])?$/i, "Private $1")
      .replace(/^Isolated data subnet(?: [AB])?$/i, "Isolated data")
        .replace(/^Public (?:egress )?subnet(?: [AB])?$/i, "Public egress");
    };
    const laneWidth = Math.max(146, ...zoneSubnets.flat().map(subnet => widthOf(subnetLabel(subnet), 16) + 42));
    const shared = items.filter(entry => entry.spans.length > 1);
    const gateways = items.filter(entry => entry.resourceIcon === "internet-gateway" && !entry.spans.length);
    const gateway = gateways.length === 1 ? gateways[0] : undefined;
    const direct = items.filter(entry => !shared.includes(entry) && entry !== gateway);
    const railWidth = Math.max(284, ...tierOrder.map(tier =>
      Math.min(3, shared.filter(entry => boundaries.get(entry.spans[0])?.tier === tier).length) * (120 + routeGap) - routeGap + 24));
    const railX = laneWidth + 2 * padding + 12;
    const zoneBX = railX + railWidth + 12;
    const sides: { layout: Layout; x: number; y: number }[][] = zones.map(() => []);
    const bands: { layout: Layout; x: number; y: number }[] = [];
    const zoneCards = zones.map(zone => serviceColumn(contents(zone), laneWidth));
    let y = Math.max(...zoneCards.map(layout => layout.height));
    if (y) y += 12;
    for (const tier of tierOrder) {
      const pair = zoneSubnets.map(subnets => subnets.find(subnet => subnet.tier === tier));
      if (pair.every(subnet => !subnet)) continue;
      const members = shared.filter(entry => boundaries.get(entry.spans[0])?.tier === tier);
      const writesTo = (entry: AwsPlacement) => graph.edges.some(edge => edge.to === entry.nodeId &&
        /\b(?:write|writes|persist|update|store|save)\b/i.test(edge.label));
      const ordered = tier === "private-data" && members.length === 2 ?
        [...members].sort((a, b) => Number(writesTo(a)) - Number(writesTo(b))) : members;
      const tierCards = ordered.map(entry => nodeCard(entry, "service", 120));
      const tierTitle = tier === "private-app" ? "Both app subnets" :
        tier === "private-data" ? "Both data subnets" : "Both public subnets";
      const tierLayout = tierCards.length ? framed(
        visualGroup(boundary.id + "_" + tier, "subnet-span", subnetOverlays ? "" : tierTitle),
        cardGrid(tierCards, 3, routeGap, 30), railWidth,
      ) : empty();
      const subnetContents = pair.map(subnet => subnet ? subnetCards(subnet, laneWidth) : empty());
      const layouts = pair.map((subnet, index) => {
        if (!subnet) return empty();
        const inside = subnetContents[index];
        const attachments = members.filter(entry => entry.spans.includes(subnet.id));
        const notes = attachments.length ? subnetOverlays ? [] : ["Shared subnet attachment"] :
          inside.cards.length || isReservedAwsSubnet(subnet) ? [] : ["No resource placement specified"];
        const layout = framed({ ...subnet, label: subnetLabel(subnet) }, inside, laneWidth, attachments.length ? 78 : 0, notes);
        if (attachments.length) layout.frames[0].attached = {
          nodes: attachments.map(entry => entry.nodeId), side: index ? "left" : "right",
        };
        return layout;
      });
      const overlay = subnetOverlays && members.length > 0;
      // A shared strip below any subnet-local cards keeps those services out of the span.
      const directHeight = Math.max(...subnetContents.map(layout => layout.height));
      const sharedOffset = overlay && directHeight ? directHeight + 12 : 0;
      const height = Math.max(tierLayout.height + sharedOffset, ...layouts.map(layout => layout.height));
      for (const [index, layout] of layouts.entries()) {
        if (!layout.width) continue;
        sides[index].push({ layout: { ...layout, height, frames: [
          { ...layout.frames[0], height }, ...layout.frames.slice(1),
        ] }, x: 0, y });
      }
      if (tierLayout.width) {
        const bandHeight = height - sharedOffset;
        const span = { ...tierLayout.frames[0], height: bandHeight };
        if (overlay && pair[0] && pair[1]) {
          const inset = 8;
          const top = headingHeight - 5;
          const nodeIds = ordered.map(entry => entry.nodeId);
          // The row and inset come from these exact subnet frames, with the service cards in the gutter.
          span.x = padding + inset - railX;
          span.y = top;
          span.width = zoneBX + layouts[1].width - 2 * inset;
          span.height = bandHeight - top - inset;
          span.subnetSpan = {
            subnetIds: [pair[0].id, pair[1].id],
            nodeIds,
            description: nodeIds.map(id => nodes.get(id)!.label).join(", ") +
              " attached to " + pair[0].label + " and " + pair[1].label,
          };
        }
        bands.push({
          layout: { ...tierLayout, height: bandHeight, frames: [span, ...tierLayout.frames.slice(1)] },
          x: railX, y: y + headingHeight + sharedOffset,
        });
      }
      y += height + (tier === "private-app" ? 40 : tier === "public" && requestLanes ? 64 : 16);
    }
    const height = Math.max(...sides.flat().map(({ y, layout }) => y + layout.height));
    const zoned = zones.map((zone, index) => ({
      layout: framed({ ...zone, label: zone.label.replace(/^Availability Zone /i, "AZ ") },
        { ...at([{ layout: zoneCards[index], x: 0, y: 0 }, ...sides[index]]), height }, laneWidth + 2 * padding),
      x: index === 0 ? 0 : zoneBX, y: 0,
    }));
    const above = cardGrid(direct.map(entry => nodeCard(entry)), 3, 30);
    const gatewayLayout = gateway && nodeCard(gateway, "attachment", 118);
    const content = at([
      { layout: above, x: 0, y: 0 },
      { layout: at([...zoned, ...bands]), x: 0, y: Math.max(above.height ? above.height + 16 : 0, gatewayLayout ? 35 : 0) },
      ...(gatewayLayout ? [{ layout: gatewayLayout, x: railX + railWidth / 2 - 59, y: -53 }] : []),
    ]);
    return framed(boundary, content);
  }

  function placeRegionalS3(boundary: AwsBoundary, layout: Layout) {
    const path = s3Paths?.get(boundary.id);
    if (!path) return layout;
    const frame = layout.frames[0];
    const worker = layout.cards.find(card => card.id === path.workload);
    const workerIcon = worker && cardGeometry(worker).icon;
    const y = workerIcon ? workerIcon.y + workerIcon.height / 2 : frame.y + headingHeight + iconSize / 2;
    const endpoint = nodeCard(path.endpoint, "attachment", 104);
    const bucket = nodeCard(path.bucket, "service", 148);
    const atHeight = (cell: Layout) => {
      const icon = cardGeometry(cell.cards[0]).icon;
      return y - icon.y - icon.height / 2;
    };
    // The endpoint straddles the VPC edge. The bucket stays in the enclosing Region.
    return at([
      { layout, x: 0, y: 0 },
      { layout: endpoint, x: frame.x + frame.width - endpoint.width / 2, y: atHeight(endpoint) },
      { layout: bucket, x: frame.x + frame.width + endpoint.width / 2 + gap + 10, y: atHeight(bucket) },
    ]);
  }

  function section(boundary: AwsBoundary): Layout {
    const nested = children.get(boundary.id) || [];
    const items = contents(boundary);
    switch (boundary.kind) {
      case "account": {
        const flowCards = websiteFlows.filter(flow => flow.accountId === boundary.id).map(flow => {
          const originGroup = framed(visualGroup("origins_" + flow.nodeId, "origins", "Regional · " + flow.regionLabel),
            stack(flow.origins.map(id => nodeCard(placed.get(id)!, "service", edgeWidth - 2 * padding)), 26));
          return framed(visualGroup("website_" + flow.nodeId, "flow", "Static website + forms"), stack([
            nodeCard(placed.get(flow.nodeId)!, "service", edgeWidth),
            ...(flow.rewriteId ? [nodeCard(placed.get(flow.rewriteId)!, "companion", edgeWidth)] : []), originGroup,
          ], 20));
        });
        const global = nested.filter(item => item.kind === "global");
        const globalIds = new Set(global.flatMap(item => (placements.get(item.id) || []).filter(entry => subjects[entry.nodeId]?.key === "cloudfront").map(entry => entry.nodeId)));
        const allRegions = nested.filter(item => item.kind === "region");
        const edgeRegions = allRegions.filter(region => {
          if ((children.get(region.id) || []).length) return false;
          const services = contents(region);
          return services.length > 0 && services.every(entry => /\b(?:ACM|Certificate Manager)\b/i.test(nodes.get(entry.nodeId)!.label) &&
            graph.edges.some(link => (link.from === entry.nodeId && globalIds.has(link.to) ||
              link.to === entry.nodeId && globalIds.has(link.from)) && /\b(?:certificate|TLS)\b/i.test(link.label)));
        });
        const edge = stack([...global.map(section), ...edgeRegions.map(section), ...flowCards], 15);
        const regions = stack(allRegions.filter(item => !edgeRegions.includes(item)).map(section), gap);
        const singleAccount = (children.get(null) || []).filter(item => item.kind === "account").length === 1;
        const header = singleAccount ? { ...boundary, label: "AWS Cloud · " + boundary.label } : boundary;
        const edgeGap = input.rendererVersion === flowPlacementRendererVersion && edge.cards.some(card =>
          subjects[card.id]?.key === "cloudfront" && graph.edges.some(link =>
            link.from === card.id && subjects[link.to]?.key === "s3")) ? 132 : 18;
        const layout = framed(header, stack([cardGrid(items.map(entry => nodeCard(entry)), 3), stack([edge, regions], edgeGap, true)], gap));
        if (singleAccount) layout.frames[0].cloudHeader = true;
        return layout;
      }
      case "region": {
        const networks = nested.filter(item => item.kind === "vpc").map(section);
        const operations = stack(nested.filter(item => item.kind === "regional").map(section), gap);
        if (networks.length === 1) {
          const network = networks[0];
          const zones = network.frames.filter(frame => frame.boundary.kind === "az");
          const end = operations.height - network.height;
          const dataSubnets = network.frames.filter(frame => frame.boundary.tier === "private-data");
          const sameBottom = zones.length > 1 && dataSubnets.length === zones.length && dataSubnets.every(subnet =>
            zones.some(zone => zone.boundary.id === subnet.boundary.parentId && zone.y + zone.height - subnet.y - subnet.height === padding));
          if (end > 0 && sameBottom) {
            network.height += end;
            network.frames = network.frames.map(frame => frame.boundary.kind === "vpc" || zones.includes(frame) || dataSubnets.includes(frame)
              ? { ...frame, height: frame.height + end } : frame);
          }
        }
        const vpcs = stack(networks, gap);
        // Leave room between regional cards for a direct arrow and its caption.
        const clearance = placement?.clearance ?? 0;
        const columnGap = (input.spacing === "spacious" ? 108 : 88) + clearance;
        const rowGap = (input.spacing === "spacious" ? 56 : 44) + clearance;
        const supporting = new Set(topology.supportingEdges);
        const requestPairs = new Set(graph.edges.flatMap((edge, index) =>
          awsFlowKind(edge, subjects, supporting.has(index)) === "request" ? [`${edge.from}/${edge.to}`] : []));
        const active = presentation && visiblePathNodes.size ? items.filter(entry => visiblePathNodes.has(entry.nodeId)) : items;
        const ancillary = items.filter(entry => !active.includes(entry));
        const choices = new Map<string, AwsPlacement[]>();
        for (const entry of active) {
          const workflow = displayNodes.get(entry.nodeId)?.workflow;
          if (workflow && active.some(item => item.nodeId === workflow))
            choices.set(workflow, [...choices.get(workflow) ?? [], entry]);
        }
        const decisions = new Set([...choices.values()].flat().map(entry => entry.nodeId));
        const scene = active.filter(entry => !decisions.has(entry.nodeId)).map(entry => {
          const primitives = choices.get(entry.nodeId);
          return primitives ? framed(visualGroup("workflow_" + entry.nodeId, "workflow", "Workflow states"),
            stack([nodeCard(entry), ...primitives.map(decision => nodeCard(decision))], 48)) : nodeCard(entry);
        });
        const columns = presentation && input.direction === "TB" ? 2 : 3;
        const grouped = new Map<string, Layout[]>();
        if (journeyRows) {
          const flowOrder = presentation?.flows.filter(flow => flow.required && flow.role !== "response") ?? [];
          for (const cell of scene) {
            const id = cell.cards[0].id;
            const flow = flowOrder.find(hint => hint.to === id || hint.from === id);
            const key = flow?.journey ?? "";
            grouped.set(key, [...grouped.get(key) ?? [], cell]);
          }
        }
        const forward = placement?.ranked ? presentation?.flows.filter(flow =>
          flow.required && !["response", "configuration", "dependency"].includes(flow.role)) : undefined;
        const placedFlow = forward && rankedFlowPositions(scene, forward, columnGap, rowGap + 16);
        const services = placedFlow ? at(placedFlow) : grouped.size > 1 ?
          stack([...grouped.values()].map(row => cardGrid(row, columns, columnGap, rowGap)), rowGap) :
          cardGrid(scene, columns, columnGap, rowGap,
            (a, b) => requestPairs.has(`${a}/${b}`) && requestPairs.has(`${b}/${a}`), choices.size > 0);
        const support = cardGrid(ancillary.map(entry => nodeCard(entry, "service", 120)), columns, 26, 22);
        if (traffic?.routes.region === boundary.id) {
          const place = (id: string, center: number, y: number) => {
            const layout = nodeCard(placed.get(id)!);
            return { layout, x: center-layout.width/2, y };
          };
          if (traffic.kind === "collaboration") {
            const { api, identity, resolver, table, bucket } = traffic.routes;
            const { gatewayX, gatewayY } = collaborationGrid;
            const spacing = input.spacing === "spacious" ? 28 : 0;
            const cells = at([
              place(api, gatewayX, gatewayY), place(identity, 226, 191),
              place(resolver, 828+spacing, 164), place(table, 1096+2*spacing, 164), place(bucket, 91, 26),
            ]);
            // Resolver returns stay inside the same Region as the API.
            return framed(boundary, cells, 0, cells.height + headingHeight + padding + 120);
          }
          const { api, workflow, lookup, queue, logs, result, source, images, vpc } = traffic.routes;
          const network = networks.find(layout => layout.frames[0].boundary.id === vpc)!;
          if (traffic.routes.gateway && s3Paths?.has(vpc)) {
            const worker = network.cards.find(card => card.id === traffic.routes.worker)!;
            const networkX = 382, networkY = 393;
            const workerX = networkX + worker.x + worker.width / 2;
            const cells = at([
              place(api, 92, 84), place(workflow, 430, 84), place(lookup, 92, 250),
              place(queue, workerX, 84), place(logs, 180, networkY + worker.y + 153),
              { layout: network, x: networkX, y: networkY },
            ]);
            const used = new Set(cells.cards.map(card => card.id));
            const remainder = cardGrid(items.filter(entry => !used.has(entry.nodeId) && !regionalAttached.has(entry.nodeId))
              .map(entry => nodeCard(entry, "service", 120)), 4, 34, 26);
            return framed(boundary, stack([cells, remainder, operations], 35));
          }
          const egress = topology.placements.some(entry => entry.resourceIcon === "nat-gateway");
          const x = egress ? 610 : 485;
          const y = egress ? 605 : 416;
          const cells = [
            place(api, 92, 84), place(workflow, egress ? 398 : 465, 84), place(lookup, 92, 258),
            place(queue, x+(egress ? 350 : 314), 84), place(logs, x+(egress ? 345 : 190), 430),
            place(result, 92, egress ? 920 : 630), place(source, egress ? x+278 : 280, egress ? 1045 : 811),
            ...(images ? [place(images, x+510, 1060)] : []),
          ];
          const used = new Set(cells.flatMap(cell => cell.layout.cards.map(card => card.id)));
          const extra = cardGrid(items.filter(entry => !used.has(entry.nodeId)).map(entry => nodeCard(entry)), 3, gap);
          const body = at([...cells, { layout: network, x, y }]);
          return framed(boundary, stack([body, extra], 40));
        }
        if (requestLanes?.region === boundary.id) {
          const spine = stack(requestLanes.spine.map(id => nodeCard(placed.get(id)!)), columnGap, true);
          const remaining = active.filter(entry => !requestLanes.spine.includes(entry.nodeId) &&
            !requestLanes.workerPeers.includes(entry.nodeId));
          remaining.sort((a, b) => Number(b.nodeId === requestLanes.dispatch) - Number(a.nodeId === requestLanes.dispatch));
          const dispatch = stack(remaining.map(entry => nodeCard(entry)), 105, true);
          const peers = stack(requestLanes.workerPeers.map(id => nodeCard(placed.get(id)!)), 100, true);
          return framed(boundary, stack([spine, at([{ layout: dispatch, x: cardWidth + 40, y: 0 }]), vpcs,
            at([{ layout: peers, x: 22, y: 0 }]), operations, support], 92));
        }
        return framed(boundary, stack([stack([services, operations], 36, true), vpcs, support], 20));
      }
      case "vpc":
        return placeRegionalS3(boundary, boundary.id === pairedNetworkId
          ? pairedNetwork(boundary, nested) : network(boundary, nested));
      case "global": {
        if (presentation && !items.length) return empty();
        const rank = (entry: AwsPlacement) => subjects[entry.nodeId]?.key === "waf" ? 0 : subjects[entry.nodeId]?.key === "cloudfront" ? 1 : 2;
        return framed(boundary, serviceColumn([...items].sort((a, b) => rank(a) - rank(b)), edgeWidth), edgeWidth + 2 * padding);
      }
      case "regional":
        return framed(accountSupport.has(boundary.id) && (!presentation || items.every(entry => !visiblePathNodes.has(entry.nodeId)))
          ? { ...boundary, label: "Supporting services" } : boundary,
          cardGrid(items.map(entry => nodeCard(entry, "service", 108)), 3, 18, 16));
      case "external": {
        if (presentation && !items.length) return empty();
        if (traffic?.kind === "collaboration") {
          return at(items.map(entry => {
            const main = entry.nodeId === traffic.routes.a;
            const { gatewayX, authorY, readerY } = collaborationGrid;
            const center = gatewayX + 2*padding - (main ? 0 : 21);
            const layout = nodeCard(entry, "actor", 122);
            const width = layout.width + 2*padding;
            const height = layout.height + 2*padding;
            const boundary = visualGroup("client_"+entry.nodeId, "actors", "");
            const body = at([{ layout, x: padding, y: padding }]);
            return { layout: { ...body, width, height, frames:[{ x:0,y:0,width,height,boundary }] },
              x: center-width/2, y: (main ? authorY : readerY)-padding };
          }));
        }
        const lanes = new Map<string, AwsPlacement[]>();
        for (const entry of items) {
          const subject = subjects[entry.nodeId];
          const label = nodes.get(entry.nodeId)!.label;
          const group = awsActorLane(subject,label);
          lanes.set(group, [...(lanes.get(group) || []), entry]);
        }
        if (![...lanes.keys()].some(Boolean)) return framed(boundary, serviceColumn(items));
        const actorWidth = presentation ? 122 : 102;
        const laneNames = ["Clients", "Engineers", "CI/CD", ""];
        const externalLanes = laneNames.flatMap((group, index) => {
          const entries = lanes.get(group);
          if (!entries?.length) return [];
          const ids = entries.map(entry => entry.nodeId);
          const sorted = [...entries].sort((a, b) => peerRank([a.nodeId]) - peerRank([b.nodeId]));
          if (!group) return [{ ids, layout: framed(boundary, serviceColumn(sorted, actorWidth)) }];
          const actors = sorted.map(entry => nodeCard(entry, "actor", actorWidth));
          const lane = desktop ? stack(actors, 22) : cardGrid(actors, 3, gap, 22);
          const layout = framed(visualGroup(boundary.id + "_" + index, "actors", group), lane, actorWidth + 2 * padding);
          return [{ ids, layout }];
        });
        const ordered = externalLanes.sort((a, b) => peerRank(a.ids) - peerRank(b.ids));
        if (!requestLanes) return stack(ordered.map(item => item.layout), 29);
        let bottom = -29;
        return at(ordered.map(({ ids, layout }) => {
          const peer = peerRank(ids);
          const center = layout.cards[0].y + layout.cards[0].height / 2;
          const aligned = Number.isFinite(peer) ? peer - headingHeight - center : 0;
          const y = Math.max(bottom + 29, ids.includes(requestLanes.actor) ? 0 : aligned);
          bottom = y + layout.height;
          return { layout, x: 0, y };
        }));
      }
      default:
        return framed(boundary, serviceColumn(items), cardWidth + 2 * padding);
    }
  }

  function peerRank(ids: string[]) {
    const ranks = ids.flatMap(id => externalPeers.has(id) ? [externalPeers.get(id)!] : []);
    return ranks.length ? ranks.reduce((total, rank) => total + rank, 0) / ranks.length : Infinity;
  }

  const roots = children.get(null) || [];
  const accounts = roots.filter(item => item.kind === "account").map(section);
  const cloud = accounts.length === 1 ? accounts[0] : accounts.length ? framed({
    id: "aws_cloud", label: "AWS Cloud", kind: "cloud", parentId: null, tier: null,
  }, stack(accounts, gap)) : empty();
  if (presentation?.flows.length) {
    const ownedCards = new Map(cloud.cards.map(card => [card.id, card]));
    for (const placement of visiblePlacements) {
      if (boundaries.get(placement.boundaryId)?.kind !== "external") continue;
      const peers = presentation.flows.filter(flow => flow.required).flatMap(flow => {
        const other = flow.from === placement.nodeId ? flow.to : flow.to === placement.nodeId ? flow.from : null;
        const card = other && ownedCards.get(other);
        return card ? [desktop ? card.y + card.height / 2 : card.x + card.width / 2] : [];
      });
      if (peers.length) externalPeers.set(placement.nodeId, peers.reduce((total, rank) => total + rank, 0) / peers.length);
    }
  }
  const outside = roots.filter(item => item.kind !== "account").map(section);
  const providers = new Map<string, Layout[]>();
  for (const ref of input.references.filter(ref => !ref.bound))
    providers.set(ref.provider, [...(providers.get(ref.provider) || []), cardLayout(ref.id, ref.name, undefined, "reference", cardWidth, ref.status)]);
  for (const [index, [label, capabilities]] of [...providers].entries())
    outside.push(framed({ id: "shared_" + index, label, kind: "shared", parentId: null, tier: null }, stack(capabilities, gap)));
  const outsideLayout = stack(outside.sort((a, b) =>
    peerRank(a.cards.map(card => card.id)) - peerRank(b.cards.map(card => card.id))), gap, !desktop);
  const entryGap = input.rendererVersion === flowPlacementRendererVersion && outsideLayout.cards.length > 1 &&
    cloud.cards.some(card => subjects[card.id]?.key === "cloudfront") ? 52 : gap;
  const layout = traffic?.kind === "collaboration" ? at([
    { layout: cloud, x: 0, y: collaborationGrid.regionY },
    { layout: outsideLayout, x: 0, y: 0 },
  ]) : desktop ? at([
    { layout: outsideLayout, x: 0, y: headingHeight + (traffic?.kind === "split-batch" ? 84 : 0) },
    { layout: cloud, x: outsideLayout.width + (outsideLayout.width ? traffic?.kind === "split-batch" ? 136 : presentation ? 70 : 34 : 0), y: 0 },
  ]) : stack([outsideLayout, cloud], entryGap, desktop);
  const sparse = layout.cards.length < 10;
  const boxes = [...layout.frames, ...layout.cards];
  const left = Math.min(0, ...boxes.map(box => box.x));
  const top = Math.min(0, ...boxes.map(box => box.y));
  const right = Math.max(layout.width, ...boxes.map(box => box.x + box.width));
  const bottom = Math.max(layout.height, ...boxes.map(box => box.y + box.height));
  const marginY = sparse ? 14 : 20;
  const legendSpace = hasLegend ? 40 : 0;
  return {
    ...at([{ layout, x: 22 - left, y: marginY - top + legendSpace }]),
    width: right - left + 44,
    height: bottom - top + 2 * marginY + legendSpace + (traffic?.kind === "collaboration" ? 92 : 0),
  };
}

const styles: Record<DrawingBoundary["kind"], [string, string]> = {
  cloud: ["#fff", "#25354a"], account: ["#fff", "#35465c"], external: ["#f5f7fb", "#6d7e94"], unplaced: ["#fff8ec", "#a15b17"],
  global: ["#f5f7fa", "#536781"], region: ["#fff", "#087d88"], vpc: ["#fff", "#7540d8"],
  az: ["#fff", "#2780aa"], subnet: ["#e3f3f4", "#136e90"], regional: ["#f5f7fa", "#536781"],
  shared: ["#f5f7fb", "#6d7e94"], workflow: ["#fbf8fd", "#9574ae"],
  compute: ["#fff", "#bb5500"], flow: ["#f7f9fc", "#536781"], origins: ["none", "#536781"], actors: ["none", "#344d69"], "subnet-span": ["#f2f5fc", "#8295b5"],
};
const xml = (value: string) => [...value].filter(char => {
  const code = char.codePointAt(0)!;
  return [9, 10, 13].includes(code) || (code >= 32 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000;
}).join("").replace(/[&<>"']/g, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]!);
const rect = (box: Box, fill: string, stroke: string, extra = "") =>
  `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="${fill}" stroke="${stroke}" ${extra}/>`;
const text = (x: number, y: number, value: string, size: number, fill: string, weight = 400, centred = false, hidden = false) =>
  `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" font-weight="${weight}"${centred ? ' text-anchor="middle"' : ""}${hidden ? ' visibility="hidden" aria-hidden="true"' : ""}>${xml(value)}</text>`;
const path = (points: Point[]) => points.map((point, i) => `${i ? "L" : "M"}${point.x},${point.y}`).join(" ");

function frameSvg(frame: Frame, subnetOverlays: boolean, captionMask: string, alignSubnetHeader: boolean) {
  const { boundary, y } = frame;
  const headerBounds = alignSubnetHeader && boundary.kind === "subnet" ? frame : frame.originalLabelBounds ?? frame;
  const { x, width: titleWidth } = headerBounds;
  const [fill, stroke] = boundary.tier === "public" ? ["#eff4e7", "#457000"] : styles[boundary.kind];
  const dashed = ["region", "az", "unplaced"].includes(boundary.kind) ? 'stroke-dasharray="6 4"' : "";
  const groupIcon = boundary.kind === "cloud" || frame.cloudHeader ? "cloud" : boundary.kind === "region" ? "aws-region" :
    boundary.kind === "vpc" ? "vpc" : boundary.kind === "subnet" && !frame.workload ? boundary.tier === "public" ? "public-subnet" : "private-subnet" : undefined;
  const icon = groupIcon ? artwork(groupIcon) : boundary.kind === "compute" ? officialIcon("ecs") : undefined;
  const symbol = icon ? `<image x="${frame.elkHeading?.left ?? x + 1}" y="${y + 1}" width="30" height="30" href="${icon}"/>` : "";
  if (frame.subnetSpan) {
    const { subnetIds, nodeIds, description } = frame.subnetSpan;
    return `<g data-aws-subnet-span="${subnetIds.map(xml).join(" ")}" data-span-members="${nodeIds.map(xml).join(" ")}"><title>${xml(description)}</title>` +
      rect(frame, "none", "#4b6487", `rx="5" stroke-width="2" stroke-dasharray="6 4"${captionMask}`) +
      (frame.detachedSpan ? text(frame.x + 8, y + 19, "Shared subnet placement", 13, muted, 600) : "") + "</g>";
  }
  if (boundary.kind === "subnet-span") {
    return `<g aria-hidden="true">${rect(frame, fill, stroke, 'rx="4" stroke-dasharray="4 4"')}` +
      text(x + frame.width / 2, y + 20, boundary.label, 15, ink, 700, true) + "</g>";
  }
  const open = `<g class="cluster" data-boundary-kind="${boundary.kind}" data-boundary-id="${xml(boundary.id)}"${frame.attached ? ` data-subnet-attachments="${frame.attached.nodes.map(xml).join(" ")}"` : ""}>`;
  if (boundary.kind === "actors" || boundary.kind === "origins") {
    const label = boundary.label ? text(boundary.kind === "actors" ? x + frame.width / 2 : x + 12,
      y + 20, boundary.label, 13, stroke, 700, boundary.kind === "actors") : "";
    return open + rect(frame,"none","none",'aria-hidden="true"') + label + "</g>";
  }
  const outline = boundary.kind === "subnet" ? "none" : ["global", "regional", "flow"].includes(boundary.kind) ? "#c5d0de" : stroke;
  const centred = boundary.kind === "az";
  const notes = (frame.notes || []).map((line, index, list) =>
    text(x + padding, y + frame.height - 10 - (list.length - 1 - index) * 15, line, 12.5, muted, 400, false, boundary.kind === "compute")).join("");
  const join = !subnetOverlays && frame.attached && (() => {
    const side = frame.attached.side === "left" ? -1 : 1;
    const start = side === -1 ? x : x + frame.width;
    const centerY = y + frame.height - 18;
    return `<path d="M${start - side * 6} ${centerY}h${side * 30}" stroke="#628eac" stroke-width="1.5"/>` +
      `<circle cx="${start - side * 6}" cy="${centerY}" r="2.5" fill="#628eac"/>`;
  })();
  const alongOutside = joinedAwsZoneOutline(frame);
  const panel = alongOutside
    ? rect(frame, fill, "none") + `<path d="${alongOutside}" fill="none" stroke="${outline}" ${dashed}${captionMask}/>`
    : rect(frame, fill, outline, dashed);
  return open + panel + symbol +
    (frame.elkHeading ? frame.elkHeading.lines.map((line,i,lines) => text(frame.elkHeading!.left + (symbol ? 37 : 0),
      y + (lines.length > 1 ? 15 : 21) + 14*i, line, frame.elkHeading!.size, stroke, 700)).join("") :
      text(centred ? x + titleWidth / 2 : x + (symbol ? frameTitleInset : 12), y + 21, boundary.label, 15.5, stroke, 700, centred)) + notes + (join || "") + "</g>";
}

function cardGeometry(card: Card) {
  const center = card.x + card.width / 2;
  const size = card.iconSize ?? iconSize;
  const icon = { x: center - size / 2, y: card.y + iconTop, width: size, height: size };
  const titleY = card.icon ? icon.y + icon.height + 19 : card.y + 18;
  const width = Math.ceil(Math.max(...card.headings.map(line => widthOf(line, 15)), ...card.status.map(line => widthOf(line, 13)))) + 4;
  const label = { x: center - width / 2, y: titleY - 15, width, height: 19 + (card.headings.length + card.status.length - 1) * 17 };
  const hitWidth = Math.max(card.icon ? size : 0, width);
  const hit = { x: center - hitWidth / 2, y: card.y, width: hitWidth, height: label.y + label.height - card.y };
  // Leave room beside short labels for badges at the icon corners.
  if (card.workload) {
    hit.width = Math.max(hit.width, size + 40);
    hit.x = center - hit.width / 2;
  }
  return { icon, label, titleY, center, hit };
}

const outlineInk = new Map([
  [artwork("users"), "actor"], [artwork("sensor"), "actor"], [artwork("s3-bucket"), "storage"],
  [artwork("internet-gateway"), "gateway"], [artwork("gateway-endpoint"), "gateway"], [artwork("nat-gateway"), "gateway"],
]);

function cardSvg(card: Card) {
  const { icon, titleY, center } = cardGeometry(card);
  const image = card.icon && /^data:image\/(?:svg\+xml|png);base64,[A-Za-z0-9+/=]+$/.test(card.icon)
    ? `<image x="${icon.x}" y="${icon.y}" width="${icon.width}" height="${icon.height}" href="${card.icon}"/>` : "";
  const inkType = card.icon && outlineInk.get(card.icon);
  return `<g data-topology-node="${xml(card.id)}" data-node-layout="${card.mode}"${inkType ? ` data-outline-icon="${inkType}"` : ""}><title>${xml(card.title)}</title>` + image +
    card.headings.map((line, index) => text(center, titleY + index * 17, line, 15, ink, 700, true)).join("") +
    card.status.map((line, index) => text(center, titleY + (card.headings.length + index) * 17,
      line, 13, card.mode === "reference" ? muted : "#985517", 600, true)).join("") + "</g>";
}

function batchRouting(batch: SplitBatchTraffic, topology: AwsTopology) {
  const kind = new Map(topology.placements.map(p => [p.nodeId,p.resourceIcon]));
  const rules: { matches: (from:string,to:string)=>boolean; ports:RoutePorts }[] = [
    { matches: (from,to) => from===batch.worker && to===batch.logs, ports: {source:{side:"right"},target:{side:"bottom"}} },
    { matches: (from,to) => from===batch.worker && to===batch.images, ports: {source:{side:"bottom"},target:{side:"top"}} },
    { matches: (_,to) => kind.get(to)==="nat-gateway", ports: {source:{side:"top"},target:{side:"bottom"}} },
    { matches: (from,to) => kind.get(from)==="nat-gateway" && kind.get(to)==="internet-gateway", ports: {source:{side:"right"},target:{side:"bottom"}} },
    { matches: (from,to) => from===batch.actor && to===batch.result, ports:{source:{side:"bottom",offset:0},target:{side:"left",offset:0}} },
    { matches: (from,to) => from===batch.queue && to===batch.worker, ports:{source:{side:"bottom"},target:{side:"right"}} },
    { matches: (from,to) => from===batch.worker && kind.get(to)==="gateway-endpoint", ports:{source:{side:"left"},target:{side:"right"}} },
    { matches: (from,to) => kind.get(from)==="gateway-endpoint" && to===batch.source,
      ports:{source:{side:"left",offset:15},target:{side:"right",offset:0}} },
    { matches: (from,to) => kind.get(from)==="gateway-endpoint" && to===batch.result,
      ports:{source:{side:"left",offset:-15},target:{side:"right",offset:0}} },
  ];
  return (from: string,to: string) => {
    const index = rules.findIndex(rule => rule.matches(from,to));
    return { ports: rules[index]?.ports, rank: index === -1 ? rules.length : index };
  };
}

function collides(a: Box, b: Box) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** Use the same measured artwork, service identities and flow captions for both renderers. */
// Observed groups are explicit. Do not infer new parents or hide unconnected
// resources using the narrative layout heuristics for authored designs.
function workloadSeed({ graph, topology }: Input): Layout {
  const nodes = new Map(graph.nodes.map(n => [n.id, n]));
  const frames = topology.boundaries.map(boundary => ({ boundary, workload: true, x: 0, y: 0, width: 0, height: 0 }));
  const cards = topology.placements.map(p => {
    const node = nodes.get(p.nodeId)!;
    const icon = p.resourceIcon ? artwork(p.resourceIcon) : node.icon ? officialIcon(node.icon) : artwork("cloud");
    return { ...cardLayout(node.id, node.label, icon, "service", 184).cards[0], workload: true };
  });
  return { width: 0, height: 0, cards, frames };
}

export async function renderElkAwsTopology(source: string, engine: ELK): Promise<RenderedDiagram> {
  const input: Input = JSON.parse(source.slice(prefix.length));
  const manifest = awsLayoutManifest(source)!;
  const order = input.rendererVersion === orderFlowRendererVersion && awsOrderFlow(input.graph, input.topology);
  const seed = input.workload ? workloadSeed(input) : diagramLayout(
    input,
    false,
    false,
    undefined,
    undefined,
    undefined,
    input.rendererVersion === flowPlacementRendererVersion
      ? awsOptionalOperations(input.graph, input.topology, input.subjects)
      : undefined,
    order || undefined,
  );
  const idForKey = (key?: string | null) => key?.replace(/^frame:(?:synthetic:)?/, "");
  const containing = (b: Box) =>
    seed.frames
      .filter(
        (f) =>
          f !== b && f.x <= b.x && f.y <= b.y && f.x + f.width >= b.x + b.width && f.y + f.height >= b.y + b.height,
      )
      .sort((a, c) => a.width * a.height - c.width * c.height)[0]?.boundary.id;
  const frames = seed.frames.map((f) => {
    const b = f.boundary;
    let parent =
      idForKey(manifest.frames["frame:synthetic:" + b.id] ?? manifest.frames["frame:" + b.id]) ??
      b.parentId ??
      undefined;
    if (input.workload) parent = b.parentId ?? undefined;
    if (b.kind === "actors" && !containing(f)) parent = undefined;
    if (f.subnetSpan)
      parent = input.topology.placements.find((p) => p.nodeId === f.subnetSpan!.nodeIds[0])?.boundaryId;
    return {
      id: b.id,
      kind: b.kind,
      label: b.label,
      parent,
      notes: f.notes?.length ?? 0,
      span: f.subnetSpan?.nodeIds,
    };
  });
  const glyphs = seed.cards.map((card) => {
    const { hit, icon } = cardGeometry(card);
    const span = seed.frames.find((f) => f.subnetSpan?.nodeIds.includes(card.id));
    const declared = input.workload
      ? input.topology.placements.find(p => p.nodeId === card.id)?.boundaryId
      : idForKey(manifest.identity.nodes.find((n) => n.key === card.id)?.frame);
    return {
      id: card.id,
      width: hit.width,
      height: hit.height,
      icon: card.icon ? { ...icon, x: icon.x - hit.x, y: icon.y - hit.y } : undefined,
      parent: span?.boundary.id ?? (frames.some((f) => f.id === declared) ? declared : containing(hit)),
    };
  });
  if (input.workload) {
    // A region with just one small service can be narrower than its heading.
    // Keep the service centred and leave a clear lane for incoming vertical routes.
    for (const region of frames.filter(f => f.kind === "region")) {
      const children = glyphs.filter(g => g.parent === region.id);
      if (children.length !== 1 || frames.some(f => f.parent === region.id)) continue;
      const child = children[0];
      const incoming = input.direction === "TB" && input.graph.edges.some(e => e.to === child.id && e.from !== child.id);
      const heading = 37 + widthOf(region.label, 13.5) + 8;
      const width = Math.max(child.width, Math.ceil(heading * (incoming ? 2 : 1)) - 16);
      if (child.icon) child.icon.x += (width - child.width) / 2;
      child.width = width;
    }
  }
  const { awsElkLayout } = await import("./aws-elk-layout.ts");
  const positions = await awsElkLayout(
    engine,
    input.graph,
    input.topology,
    glyphs,
    frames,
    input.direction,
    input.spacing,
  );
  const journeys = [...new Set(input.topology.presentation?.flows.filter((f) => f.required).map((f) => f.journey))];
  if (
    journeys.length > 1 &&
    journeys.length <= 8 &&
    journeys.reduce((w, j) => w + widthOf(j, 12) + 40, 0) <= positions.width - 38
  ) {
    positions.height += 32;
    for (const box of [...positions.cards.values(), ...positions.frames.values()]) box.y += 32;
    for (const points of positions.routes.values()) for (const p of points) p.y += 32;
  }
  const cards = seed.cards.map((card) => {
    const b = positions.cards.get(card.id)!;
    return { ...card, ...b };
  });
  const placed = seed.frames.map((f) => {
    const b = positions.frames.get(f.boundary.id);
    if (!b) throw new Error("Missing ELK group placement.");
    return { ...f, ...b };
  });
  const paths = [...positions.routes.values()].flatMap((points) =>
    points.slice(1).map((p, i) => ({
      x: Math.min(p.x, points[i].x) - 1,
      y: Math.min(p.y, points[i].y) - 1,
      width: Math.abs(p.x - points[i].x) + 2,
      height: Math.abs(p.y - points[i].y) + 2,
    })),
  );
  for (const f of placed) {
    if (f.subnetSpan) {
      const subs = f.subnetSpan.subnetIds.map((id) => positions.frames.get(id)!);
      f.detachedSpan = !subs.every((b) => b && collides(f, b));
      if (!f.detachedSpan) {
        const zones = subs
          .map((b) =>
            placed.find(
              (z) =>
                z.boundary.kind === "az" &&
                z.y <= b.y &&
                b.x + b.width / 2 >= z.x &&
                b.x + b.width / 2 <= z.x + z.width,
            ),
          )
          .filter((z) => !!z);
        if (zones.length === 2) {
          zones[0].zonePeers = { right: zones[1].boundary.id };
          zones[1].zonePeers = { left: zones[0].boundary.id };
        }
      }
      continue;
    }
    const badge = f.workload && f.boundary.kind === "subnet" ? 0 :
      ["cloud", "vpc", "region", "subnet", "compute"].includes(f.boundary.kind) || f.cloudHeader ? 37 : 0;
    const centred = f.boundary.kind === "az";
    let best = Infinity;
    for (const size of f.workload ? [15.5, 13.5, 12] : [15.5, 13.5]) {
      // Leave room for a vertical connection through the middle of a header.
      const available = f.workload && size === 12 && f.boundary.kind !== "region" ? f.width / 2 - 6 : f.width;
      const lines = wrap(f.boundary.label, Math.max(20, available - badge - 6), size, Infinity);
      if (f.workload && lines.length > 2) continue;
      const width = Math.max(0, ...lines.map((l) => widthOf(l, size))) + badge;
      const target = centred ? (f.width - width) / 2 : 2;
      for (let dx = 2; dx <= Math.max(2, f.width - width - 2); dx += 4) {
        const area = { x: f.x + dx, y: f.y + 1, width, height: Math.max(24, lines.length * 14 + 3) };
        const score =
          paths.filter((p) => collides(p, area)).length * 10000 +
          lines.length * 100 +
          Math.abs(dx - target) +
          (15.5 - size) * 5;
        if (score < best) {
          best = score;
          f.elkHeading = { left: area.x, lines, size };
        }
      }
    }
  }
  return renderTopology(
    input,
    source,
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    order || undefined,
    {
      layout: { cards, frames: placed, width: positions.width, height: positions.height },
      routes: positions.routes,
    },
  );
}

export function renderAwsTopology(source: string): RenderedDiagram | undefined {
  if (!source.startsWith(prefix)) return undefined;
  const input: Input = JSON.parse(source.slice(prefix.length));
  const order = input.rendererVersion === orderFlowRendererVersion && awsOrderFlow(input.graph, input.topology);
  if (order) return renderTopology(input, source, false, undefined, undefined, undefined, undefined, undefined, order);
  const subnetOverlays = hasSubnetOverlays(input.rendererVersion);
  if (input.rendererVersion === trafficRendererVersion || (subnetOverlays && input.direction === "LR")) {
    const collaboration = collaborationTraffic(input.graph, input.topology, input.rendererVersion === flowPlacementRendererVersion);
    if (collaboration) return renderTopology(input, source, false, undefined, undefined, {kind:"collaboration",routes:collaboration});
    const batch = splitBatchTraffic(input.graph, input.topology, input.rendererVersion === flowPlacementRendererVersion);
    if (batch && (!batch.gateway || awsRegionalS3Paths(input.graph, input.topology, input.subjects).has(batch.vpc))) {
      input.topology = trafficTopology(input.graph,input.topology);
      const routed = renderBatchLayout(input, source, undefined, { kind: "split-batch", routes: batch });
      if (routed.connections?.length === input.graph.edges.length && routed.clarity.connectionCrossings === 0 &&
          routed.connections.every(({ points }) => points.slice(1).every((point, i) =>
            point.x === points[i].x || point.y === points[i].y))) return routed;
    }
  }
  const regular = renderTopology(input, source, false);
  const normal = input.rendererVersion === flowPlacementRendererVersion ?
    chooseFlowPlacement(input, source, regular) : regular;
  const journeys = new Set(input.topology.presentation?.flows.filter(flow => flow.required).map(flow => flow.journey));
  if (journeys.size < 2 || input.graph.nodes.length > 32) return normal;
  const alternate = renderTopology(input, source, true);
  const cost = (diagram: RenderedDiagram) => Math.sqrt(diagram.width * diagram.height) * clarityPenalty(diagram.clarity, 1);
  const useJourneyRows = alternate.connections!.length === normal.connections!.length
    ? (input.rendererVersion !== flowPlacementRendererVersion ||
      alternate.clarity.connectionCrossings <= normal.clarity.connectionCrossings &&
      (alternate.clarity.requiredLabelsInKey ?? 0) <= (normal.clarity.requiredLabelsInKey ?? 0)) &&
      cost(alternate) < cost(normal) : alternate.connections!.length > normal.connections!.length;
  let best = useJourneyRows ? alternate : normal;
  const lanes = input.rendererVersion === pairedRequestRendererVersion || subnetOverlays ? pairedRequestLanes(input) : undefined;
  if (lanes) {
    const candidate = renderBatchLayout(input, source, lanes);
    const clarity = candidate.clarity!;
    const prior = best.clarity!;
    if (candidate.connections!.length === input.graph.edges.length && !clarity.requiredLabelsInKey &&
        clarity.connectionCrossings < prior.connectionCrossings &&
        clarity.labelOverlaps <= prior.labelOverlaps && clarity.linesThroughLabels <= prior.linesThroughLabels &&
        (clarity.sharedPathLength ?? 0) <= Math.max(8, prior.sharedPathLength ?? 0)) return candidate;
  }
  if ((best.clarity?.connectionCrossings ?? 0) < (subnetOverlays ? 1 : 4)) return best;
  // Try bounded routing orders for dense designs without moving their nodes.
  for (const order of ["longest", "shortest", "graph"] as const) {
    const rerouted = renderTopology(input, source, useJourneyRows, order);
    const clarity = rerouted.clarity!, prior = best.clarity!;
    if (rerouted.connections!.length === best.connections!.length &&
        clarity.connectionCrossings < prior.connectionCrossings &&
        clarity.labelOverlaps <= prior.labelOverlaps && clarity.linesThroughLabels <= prior.linesThroughLabels &&
        (clarity.requiredLabelsInKey ?? 0) <= (prior.requiredLabelsInKey ?? 0) &&
        (clarity.sharedPathLength ?? 0) <= Math.max(8, prior.sharedPathLength ?? 0)) best = rerouted;
  }
  return best;
}

function chooseFlowPlacement(input: Input, source: string, regular: RenderedDiagram) {
  const primary = new Set(input.topology.presentation?.flows.filter(flow => flow.required)
    .map(flow => "edge-" + flow.edgeIndex));
  if (!primary.size || input.graph.nodes.length > 24) return regular;
  const ranked = !input.topology.boundaries.some(boundary => boundary.kind === "vpc");
  const score = (diagram: RenderedDiagram) => {
    const routes = diagram.connections?.filter(route => primary.has(route.id)) ?? [];
    const length = routes.reduce((distance, route) => distance + route.points.slice(1).reduce((sum, point, i) =>
      sum + Math.abs(point.x - route.points[i].x) + Math.abs(point.y - route.points[i].y), 0), 0);
    const bends = routes.reduce((sum, route) => sum + Math.max(0, route.points.length - 2), 0);
    return length + 42 * bends + Math.sqrt(diagram.width * diagram.height);
  };
  function improves(candidate: RenderedDiagram, prior: RenderedDiagram) {
    const after = candidate.clarity, before = prior.clarity;
    if (candidate.connections?.length !== prior.connections?.length ||
        after.labelOverlaps > before.labelOverlaps || after.linesThroughLabels > before.linesThroughLabels) return false;
    const issues = (diagram: RenderedDiagram) =>
      2 * diagram.clarity.connectionCrossings + (diagram.clarity.requiredLabelsInKey ?? 0);
    return issues(candidate) < issues(prior) || issues(candidate) === issues(prior) && score(candidate) < score(prior);
  }

  let best = regular;
  let bestPlacement: RegionalPlacement | undefined;
  const alternatives: RegionalPlacement[] = ranked ? [{ ranked }] : [];
  if (input.graph.nodes.length <= 18 && (regular.clarity.connectionCrossings || regular.clarity.requiredLabelsInKey))
    alternatives.push({ clearance: 32, order: "shortest" }, { ranked, clearance: 48, order: "graph" });
  for (const placement of alternatives) {
    const candidate = renderTopology(input, source, false, placement.order,
      undefined, undefined, undefined, placement);
    if (improves(candidate, best)) {
      best = candidate;
      bestPlacement = placement;
    }
  }
  if (ranked && input.graph.nodes.length <= 16 && best.clarity.connectionCrossings && best.clarity.connectionCrossings <= 2) {
    const primaryPaths = best.connections?.filter(route => primary.has(route.id)) ?? [];
    for (const edge of firstCrossingPair(primaryPaths)) {
      const candidate = renderTopology(input, source, false, bestPlacement?.order,
        undefined, undefined, undefined, { ...bestPlacement, firstEdge: Number(edge.slice(5)) });
      if (improves(candidate, best)) best = candidate;
      // Resolve a local conflict while preserving the other routes in the scene.
      const fixed = primaryPaths.filter(route => route.id !== edge);
      const localized = renderTopology(input, source, false, bestPlacement?.order,
        undefined, undefined, fixed, bestPlacement);
      if (improves(localized, best)) best = localized;
    }
  }
  return best;
}

function renderBatchLayout(input: Input, source: string, lanes?: RequestLanes, traffic?: Traffic) {
  const fresh = renderTopology(input, source, false, undefined, lanes, traffic);
  if (!hasAlignedSubnetHeaders(input.rendererVersion) || fresh.clarity.connectionCrossings === 0 ||
      traffic?.kind === "split-batch" && traffic.routes.gateway) return fresh;

  // Hold the clear routes in the earlier layout while rerouting any connection the new heading blocks.
  const prior = renderTopology({ ...input, rendererVersion: adjacentZonesRendererVersion }, source,
    false, undefined, lanes, traffic);
  if (prior.connections?.length !== input.graph.edges.length ||
      prior.clarity.connectionCrossings >= fresh.clarity.connectionCrossings) return fresh;

  const adjusted = renderTopology(input, source, false, undefined, lanes, traffic, prior.connections);
  const score = adjusted.clarity, baseline = fresh.clarity;
  return adjusted.connections?.length === input.graph.edges.length &&
    score.connectionCrossings < baseline.connectionCrossings &&
    score.labelOverlaps <= baseline.labelOverlaps && score.linesThroughLabels <= baseline.linesThroughLabels
    ? adjusted : fresh;
}

function renderTopology(input: Input, source: string, journeyRows: boolean, routeOrder?: "longest" | "shortest" | "graph", lanes?: RequestLanes, traffic?: Traffic, priorRoutes?: RenderedDiagram["connections"], placement?: RegionalPlacement, order?: AwsOrderFlow, elk?: {layout:Layout;routes:Positions["routes"]}): RenderedDiagram {
  const { graph, topology } = input;
  const flowHints = new Map(topology.presentation?.flows.map(flow => [flow.edgeIndex, flow]));
  const decisions = new Set(topology.presentation?.nodes.filter(node => node.kind === "decision").map(node => node.nodeId));
  const hasFlows = flowHints.size > 0 || !!order;
  const journeys = [...new Set([...flowHints.values()].filter(flow => flow.required).map(flow => flow.journey))];
  const journeyColours = ["#182a3f", "#136675", "#7044a3", "#8c4d27", "#37568a", "#7a3c63", "#396246", "#7f581e"];
  const hasLegend = journeys.length > 1 && journeys.length <= journeyColours.length;
  const optional = input.rendererVersion === flowPlacementRendererVersion ? awsOptionalOperations(graph, topology, input.subjects) : undefined;
  const { width, height, frames, cards } = elk?.layout ?? diagramLayout(input, journeyRows, hasLegend, lanes, traffic, placement, optional, order);
  const artworkFrames = elk ? frames : hasAdjacentZones(input.rendererVersion) ? joinAwsZoneColumns(frames) : frames;
  const legendWidth = hasLegend ? journeys.reduce((total, journey) => total + widthOf(journey, 12) + 40, 0) : 0;
  const legend = hasLegend && legendWidth <= width - 38 ? (() => {
    let x = 22;
    return '<g aria-label="Flow colours">' + journeys.map((journey, index) => {
      const line = `<path d="M${x},23 h20" stroke="${journeyColours[index]}" stroke-width="3"/>`;
      const caption = text(x + 27, 27, journey, 12, ink, 600);
      x += widthOf(journey, 12) + 40;
      return line + caption;
    }).join("") + "</g>";
  })() : "";
  const routingAnchors = new Map<Box, Point[]>();
  const drawingCards = cards.map(card => {
    const { hit, icon, label, center } = cardGeometry(card);
    const box = { ...card, ...hit };
    if (card.icon) {
      const mid = icon.y + icon.height / 2;
      routingAnchors.set(box, [
        { x: icon.x, y: mid }, { x: icon.x + icon.width, y: mid },
        { x: center, y: icon.y }, { x: center, y: label.y + label.height },
      ]);
    }
    return box;
  });
  const byId = new Map(drawingCards.map(card => [card.id, card]));
  const orderRoutes = order && !elk ? orderFlowRoutes(graph, order, input.direction, new Map(cards.map(card => {
    const { icon, label } = cardGeometry(card);
    return [card.id, { ...icon, labelBottom: label.y + label.height }];
  }))) : undefined;
  const alignSubnetHeaders = hasAlignedSubnetHeaders(input.rendererVersion);
  const movedHeadings: Box[] = [];
  const headings = artworkFrames.filter(frame => frame.boundary.label).map(frame => {
    const { y, boundary } = frame;
    const original = frame.originalLabelBounds ?? frame;
    const x = alignSubnetHeaders && boundary.kind === "subnet" ? frame.x : original.x;
    const { width } = original;
    const centered = boundary.kind === "az" || boundary.kind === "actors" || boundary.kind === "subnet-span";
    if (frame.elkHeading) {
      const { left, size, lines } = frame.elkHeading;
      const badge = ["cloud","vpc","region","subnet","compute"].includes(boundary.kind) || frame.cloudHeader;
      return {x:left, y:y+1, width: Math.max(...lines.map(line=>widthOf(line,size))) + (badge?38:0), height:31};
    }
    const textWidth = Math.min(width - 4, widthOf(boundary.label, 16) + (centered ? 10 : 45));
    const bounds = { x: x + (centered ? (width - textWidth) / 2 : 0), y: y + 3, width: textWidth, height: 23 };
    if (x !== original.x) movedHeadings.push(bounds);
    return bounds;
  });
  const groupNotes = frames.flatMap(({ x, y, width, height, notes }) => notes?.length
    ? [{ x: x + padding, y: y + height - notes.length * 15 - 7, width: width - 2 * padding, height: notes.length * 15 }] : []);
  const frameBorders = (items: Frame[]) => items.filter(frame => frame.boundary.label || frame.subnetSpan).flatMap(frame => [
    { x: frame.x, y: frame.y - 2, width: frame.width, height: 4 },
    { x: frame.x, y: frame.y + frame.height - 2, width: frame.width, height: 4 },
    ...(frame.zonePeers?.left ? [] : [{ x: frame.x - 2, y: frame.y, width: 4, height: frame.height }]),
    ...(frame.zonePeers?.right ? [] : [{ x: frame.x + frame.width - 2, y: frame.y, width: 4, height: frame.height }]),
  ]);
  const legendBounds = legend ? [{ x: 14, y: 9, width: legendWidth + 12, height: 26 }] : [];
  const layoutText = [...headings, ...groupNotes, ...legendBounds];
  const obstacles = [...drawingCards, ...layoutText, ...(hasFlows ? frameBorders(frames) : [])];
  const egressCaptionObstacles = artworkFrames === frames ? obstacles :
    [...drawingCards, ...layoutText, ...frameBorders(artworkFrames.filter(frame => frame.boundary.kind !== "subnet"))];
  const captionBarriers: (Box & { edgeId: string })[] = [];
  const branchSources = new Set<Box>(drawingCards.filter(card => input.subjects[card.id]?.key === "cloudfront"));
  const anchors = new Map(drawingCards.flatMap(card => {
    const points = routingAnchors.get(card);
    return points ? [[card.id,points] as const] : [];
  }));
  const planned = traffic?.kind === "collaboration" ? collaborationConnections(graph,traffic.routes,anchors) :
    traffic?.kind === "split-batch" ? splitBatchConnections(graph,traffic.routes,anchors) :
      priorRoutes ? new Map() as ReturnType<typeof clearPositionedRoutes> : undefined;
  if (priorRoutes && planned) {
    for (const [index, route] of clearPositionedRoutes(graph, priorRoutes, anchors, movedHeadings))
      planned.set(index, route);
  }
  const preset = planned && (traffic?.kind === "split-batch" || priorRoutes) ? [...planned.values()] : [];
  const fixedPaths = preset.flatMap(route => route.points.slice(1).map((to,i) => {
    const from = route.points[i];
    return { x:Math.min(from.x,to.x)-1,y:Math.min(from.y,to.y)-1,
      width:Math.abs(to.x-from.x)+2,height:Math.abs(to.y-from.y)+2 };
  }));
  const reservedPorts = preset.flatMap(route => [
    { box:byId.get(route.source.node)!,side:route.source.side,direction:"outgoing" as const },
    { box:byId.get(route.target.node)!,side:route.target.side,direction:"incoming" as const },
  ]);
  const router = elk || orderRoutes || traffic?.kind === "collaboration" ? undefined : topologyRouter(drawingCards, width, height, [...layoutText,...fixedPaths],
    captionBarriers, { anchors: routingAnchors, branchSources, separatePaths: hasFlows, lanePorts: Boolean(lanes || traffic),
      crossingCost: input.rendererVersion === flowPlacementRendererVersion ? 1800 : undefined,
      strictPortDirections: input.rendererVersion === flowPlacementRendererVersion && Boolean(priorRoutes?.length),
      splitBatch: traffic?.kind === "split-batch", reservedPorts });
  const connections: { id: string; points: Point[] }[] = [];
  const labelBounds: (Box & { edgeId: string })[] = [];
  const routeBounds: (Box & { edgeId: string })[] = [];
  const reservedCaptions = new Map<string, { box: Box & { edgeId: string; leader?: Point[] }; lines: string[] }>();
  const routes: string[] = [], supportRoutes: string[] = [];
  const labels: string[] = [];
  const hints = new Set(topology.supportingEdges), quiet = new Set<number>();
  const primaryNetwork = hasAdjacentZones(input.rendererVersion)
    ? awsPrimaryNetworkEdges(graph, topology, input.subjects) : new Set<number>();
  const nat = new Set(topology.placements.filter(entry => entry.resourceIcon === "nat-gateway").map(entry => entry.nodeId));
  const igw = new Set(topology.placements.filter(entry => entry.resourceIcon === "internet-gateway").map(entry => entry.nodeId));
  const gatewayRoute = (from: string, to: string, label: string, supporting: boolean) =>
    nat.has(from) && igw.has(to) || nat.has(to) && (!supporting || /\b(?:egress|default route)\b/i.test(label));
  const colours = { ...awsFlowColours, egress: "#16675c" };
  const nodeIcons = new Map(graph.nodes.map(node => [node.id, node.icon]));
  const loadBalancers = new Set(topology.placements.filter(entry => entry.resourceIcon === "application-load-balancer").map(entry => entry.nodeId));
  const bundles = new Map<string, number[]>();
  const bindingNodes = new Set(input.references.filter(reference => reference.bound).map(reference => reference.id));
  function routeLength(edge: ArchitectureDiagram["edges"][number]) {
    const a = byId.get(edge.from), b = byId.get(edge.to);
    return a && b ? Math.abs(a.x + a.width / 2 - b.x - b.width / 2) + Math.abs(a.y + a.height / 2 - b.y - b.height / 2) : 0;
  }
  function rank(edge: ArchitectureDiagram["edges"][number], index: number, decision: boolean) {
    switch (routeOrder) {
      case "longest": return -routeLength(edge);
      case "shortest": return routeLength(edge);
      case "graph": return index;
      default: return -Number(decision);
    }
  }
  const rules = traffic?.kind === "split-batch" ? batchRouting(traffic.routes,topology) : undefined;
  const ordered = graph.edges.map((edge, index) => {
    const flow = flowHints.get(index);
    const isOptional = optional?.has(index);
    const required = bindingNodes.has(edge.from) || bindingNodes.has(edge.to) || primaryNetwork.has(index) ||
      Boolean(flow?.required && !isOptional) || Boolean(order && !hints.has(index));
    const operational = igw.has(edge.from) &&
      ["elastic-container-registry", "cloudwatch"].includes(nodeIcons.get(edge.to) ?? input.subjects[edge.to]?.key ?? "");
    const derived = awsFlowKind(edge, input.subjects, operational || hints.has(index));
    const kind: keyof typeof colours = !required && isOptional ? "supporting" :
      flow?.role === "egress" || gatewayRoute(edge.from, edge.to, edge.label, hints.has(index)) ? "egress" :
      required && (derived === "supporting" || derived === "dns") ? "request" :
      !required && flow && ["configuration", "dependency"].includes(flow.role) ? "supporting" : derived;
    const routeTheme = kind === "request" && flow && legend && journeys.includes(flow.journey)
      ? "journey-" + (journeys.indexOf(flow.journey) % journeyColours.length) : kind;
    const client = kind === "request" && input.subjects[edge.from]?.actor && input.subjects[edge.to]?.key === "cloudfront" &&
      /^HTTPS(?: (?:API|admin(?: web)?|website|web))?$/i.test(edge.label);
    const listener = kind === "request" && loadBalancers.has(edge.from) && /\b(?:routes?|routing|target|listener)\b/i.test(edge.label);
    const group = flow ? undefined : client ? `client:${edge.from}` : listener ? `listener:${edge.from}:${edge.label}` :
      (kind === "origin" || kind === "database") ? `${kind}:${edge.to}:${edge.label}` : undefined;
    if (kind === "supporting" || kind === "dns") quiet.add(index);
    if (group) bundles.set(group, [...(bundles.get(group) || []), index]);
    const recipient = input.subjects[edge.to];
    const humanSubscriber = recipient?.actor || recipient?.key === null && /^human (?:actors?|users?)\s*:/i.test(recipient.role.trim());
    const subscriberDelivery = input.subjects[edge.from]?.key === "appsync" && humanSubscriber &&
      (required && flow?.role === "event" || /\b(?:subscriber|notifications?|subscription (?:delivery|event)|onRecordUpdated)\b/i.test(edge.label));
    const clientIngress = input.subjects[edge.from]?.actor && input.subjects[edge.to]?.key === "cloudfront";
    const originBucket = input.subjects[edge.from]?.key === "cloudfront" && input.subjects[edge.to]?.key === "s3";
    const networkPath = nat.has(edge.from) && igw.has(edge.to) ? 2 : kind === "egress" || listener ? 1 : 0;
    const decisionPath = required && (decisions.has(edge.from) || Boolean(flow && ["decision", "failure", "response"].includes(flow.role)));
    const actionWithContext = (input.rendererVersion === flowPlacementRendererVersion || order) && edge.label.length <= 44 &&
      /^(?:read .+ (?:·|and) write |iot rule\b|conditionally claim\b)/i.test(edge.label);
    const caption = actionWithContext || decisions.has(edge.from) ? edge.label :
      input.rendererVersion === flowPlacementRendererVersion || order ? flow?.caption.replace(/\s*[·–-]\s*required(?:\s*:\s*yes)?\.?$/i, "") : flow?.caption;
    const crucial = required && (subscriberDelivery || decisionPath || flow?.role === "egress");
    return { edge, index, kind, routeTheme, flow, required, group, client, subscriberDelivery, clientIngress,
      originBucket, networkPath, decisionPath, crucial, caption, batchRoute: rules?.(edge.from,edge.to) };
  }).sort((a, b) => Number(quiet.has(a.index)) - Number(quiet.has(b.index)) ||
    Number(placement?.firstEdge === b.index) - Number(placement?.firstEdge === a.index) ||
    (nat.size ? (a.batchRoute?.rank ?? 0) - (b.batchRoute?.rank ?? 0) : 0) ||
    Number(lanes?.flowPorts.has(b.index) ?? false) - Number(lanes?.flowPorts.has(a.index) ?? false) ||
    Number(b.clientIngress) - Number(a.clientIngress) || Number(b.originBucket) - Number(a.originBucket) ||
    Number(b.networkPath) - Number(a.networkPath) || Number(b.subscriberDelivery) - Number(a.subscriberDelivery) ||
    (lanes ? Number(b.flow?.role === "request") - Number(a.flow?.role === "request") : 0) ||
    rank(a.edge, a.index, Boolean(a.decisionPath)) - rank(b.edge, b.index, Boolean(b.decisionPath)));
  for (const { edge, index, kind, routeTheme, flow, required, group, subscriberDelivery, crucial, caption, batchRoute } of ordered) {
    const from = byId.get(edge.from), to = byId.get(edge.to);
    if (!from || !to) continue;
    const secondary = quiet.has(index);
    const preference = batchRoute?.ports ?? lanes?.flowPorts.get(index);
    const points = elk?.routes.get(index) ?? orderRoutes?.get(index) ?? planned?.get(index)?.points ?? router?.(from, to, !secondary, group, preference) ?? [];
    const id = `edge-${index}`;
    const color = routeTheme.startsWith("journey-") ? journeyColours[Number(routeTheme.slice(8))] : colours[kind];
    const label = xml(edge.label);
    const attrs = `data-id="${id}" data-from="${xml(edge.from)}" data-to="${xml(edge.to)}"${flow ?
      ` data-flow-role="${flow.role}" data-flow-journey="${xml(flow.journey)}" data-flow-required="${Boolean(required)}"` : ""}`;
    if (points.length > 1) {
      connections.push({ id, points });
      if (!secondary) {
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1], b = points[i];
          routeBounds.push({ x: Math.min(a.x,b.x)-1, y: Math.min(a.y,b.y)-1,
            width: Math.abs(a.x-b.x)+2, height: Math.abs(a.y-b.y)+2, edgeId: id });
        }
        const verticalPair = Math.abs(from.x + from.width / 2 - to.x - to.width / 2) < .01 &&
          Math.abs(from.y - to.y) <= 170;
        const returnPair = kind === "request" && verticalPair && edge.from !== edge.to &&
          graph.edges.some(peer => peer.from === edge.to && peer.to === edge.from);
        if (!order && traffic?.kind !== "collaboration" && (required || subscriberDelivery || returnPair)) {
          const inline = inlineCaption(caption ?? edge.label, [points], id, Boolean(required), Boolean(crucial || lanes?.flowPorts.has(index) || traffic));
          if (inline) {
            captionBarriers.push(inline.box);
            reservedCaptions.set(id, inline);
          }
        }
      }
      (secondary ? supportRoutes : routes).push(`<path class="flowchart-link" ${attrs} data-flow-kind="${kind}" d="${path(points)}" fill="none" stroke="${color}" stroke-width="${secondary ? 1.5 : 2.6}" ${secondary ? `opacity=".8" stroke-dasharray="4 5"` : ""} stroke-linejoin="round" marker-end="url(#${routeTheme})"><title>${label}</title></path>`);
    }
  }
  const primaryRoutes = connections.filter(connection => !quiet.has(Number(connection.id.slice(5))));
  function captionPosition(points: Point[], w: number, h: number, edgeId: string, required = false, gap = 3,
    labelObstacles = obstacles) {
    const segments = points.slice(1).map((end, i) => ({ start: points[i], end })).filter(({ start, end }) =>
      start.y === end.y ? Math.abs(end.x - start.x) >= (required ? Math.min(36, w) : w + 2) :
        Math.abs(end.y - start.y) >= (required ? Math.min(26, h) : h + 2))
      .sort((a, b) => Math.hypot(b.end.x - b.start.x, b.end.y - b.start.y) -
        Math.hypot(a.end.x - a.start.x, a.end.y - a.start.y));
    for (const { start, end } of segments) {
      const positions = [.5, .3, .7, .15, .85].flatMap(ratio => {
        const x = start.x + (end.x - start.x) * ratio;
        const y = start.y + (end.y - start.y) * ratio;
        const origin = { x, y };
        if (start.y === end.y) return [
          { x: x - w / 2, y: y - h - gap, leader: [origin, { x, y: y - gap }] },
          { x: x - w / 2, y: y + gap, leader: [origin, { x, y: y + gap }] },
        ];
        const left = { x: start.x - w - gap - 1, y: y - h / 2, leader: [origin, {x: x - gap - 1, y}] };
        const right = { x: start.x + gap + 1, y: y - h / 2, leader: [origin, {x: x + gap + 1, y}] };
        return start.x > width / 2 ? [left, right] : [right, left];
      });
      const box = positions.map(position =>
        ({ ...position, width: w, height: h, edgeId, leader: gap > 3 ? position.leader : undefined })).find(candidate =>
        candidate.y >= 0 && candidate.y + h < height &&
        candidate.x >= 0 && candidate.x + w < width &&
        ![...labelObstacles, ...labelBounds, ...routeBounds, ...captionBarriers.filter(box => box.edgeId !== edgeId)]
          .some(other => collides(candidate, other)) && (!candidate.leader || leaderIsClear(candidate.leader, edgeId)));
      if (box) return box;
    }
  }
  function leaderIsClear([a,b]: Point[], id: string) {
    const stem = { x: Math.min(a.x,b.x) - 1, y: Math.min(a.y,b.y) - 1,
      width: Math.abs(a.x-b.x) + 2, height: Math.abs(a.y-b.y) + 2 };
    return ![...drawingCards, ...layoutText, ...labelBounds, ...routeBounds.filter(box => box.edgeId !== id)]
      .some(box => collides(stem, box));
  }
  function inlineCaption(caption: string, paths: Point[][], id: string, required = false, allowLeader = false,
    labelObstacles = obstacles) {
    for (const maxWidth of [210, 145, 122, 100, 75]) {
      const lines = wrap(caption, maxWidth, captionSize, Infinity);
      if (lines.length > 3) continue;
      const w = Math.max(...lines.map(line => widthOf(line, captionSize))) + 10;
      const h = lines.length * captionLine + 4;
      const gaps = allowLeader ? [3, 12, 22, 34, 48, 64] : [3];
      const box = gaps.map(gap => paths.map(points => captionPosition(points, w, h, id, required, gap, labelObstacles)).find(Boolean)).find(Boolean);
      if (box) return { box, lines };
    }
  }
  const fallbackCaptions: { id: string; caption: string; endpoints: string }[] = [];
  const routeById = new Map(connections.map(connection => [connection.id, connection.points]));
  function markerOnRoute(points: Point[], badgeWidth: number, edgeId: string) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      for (const ratio of [.5, .15, .85]) {
        const box = { x: a.x + (b.x - a.x) * ratio - badgeWidth / 2,
          y: a.y + (b.y - a.y) * ratio - 8, width: badgeWidth, height: 16, edgeId };
        if (box.x >= 0 && box.y >= 0 && box.x + badgeWidth < width &&
            box.y + box.height < height && ![...obstacles, ...labelBounds].some(other => collides(box, other))) return box;
      }
    }
  }
  for (const { edge, index, kind, required, group, client, caption: action } of ordered) {
    if (!edge.label || quiet.has(index)) continue;
    const id = `edge-${index}`;
    const peers = group ? bundles.get(group) || [index] : [index];
    if (peers[0] !== index) continue;
    const relatedIds = peers.map(i => `edge-${i}`).join(" ");
    const routes = peers.map(i => routeById.get(`edge-${i}`) || []);
    const color = kind === "origin" || kind === "database" || kind === "egress" ? colours[kind] : ink;
    const label = action ?? (client && peers.length > 1 ? "HTTPS" : edge.label);
    const caption = order ? orderFlowCaption(order, edge, label) : label;
    const reserved = reservedCaptions.get(id);
    const inline = reserved && ![...labelBounds, ...routeBounds].some(box => collides(reserved.box, box))
      ? reserved : inlineCaption(caption, routes, id, Boolean(required), Boolean(required)) ??
        (kind === "egress" && egressCaptionObstacles !== obstacles
          ? inlineCaption(caption, routes, id, true, true, egressCaptionObstacles) : undefined);
    if (inline) {
      const { box, lines } = inline;
      labelBounds.push(box);
      const leader = box.leader ? `<path data-caption-leader="true" d="${path(box.leader)}" stroke="#77738a" stroke-width="1" stroke-dasharray="2 2" fill="none" aria-hidden="true"/>` : "";
      const caption = lines.map((line, i) => text(box.x + 5, box.y + captionSize + 2 + i * captionLine, line, captionSize, color, 600)).join("");
      const runs = leader ? `<g data-caption-runs="true">${caption}</g>` : caption;
      labels.push(`<g class="edgeLabel"${peers.length > 1 ? ` data-related-edges="${relatedIds}"` : ""}><g data-id="${id}">${leader}${runs}</g></g>`);
      continue;
    }
    const badgeWidth = fallbackCaptions.length < 9 ? 18 : 24;
    const marker = routes.map(points => captionPosition(points, badgeWidth, 16, id) || markerOnRoute(points, badgeWidth, id)).find(Boolean);
    // Preserve label placement and routing scores for captions without room inline.
    if (marker) labelBounds.push(marker);
    const names = (side: "from" | "to") => [...new Set(peers.map(i => graph.edges[i][side]))].map(node => byId.get(node)?.title || node).join(", ");
    fallbackCaptions.push({ id, caption, endpoints: `${names("from")} → ${names("to")}` });
  }
  const routeColours = { ...colours, ...(hasFlows ? Object.fromEntries(journeyColours.map((color, index) => ["journey-" + index, color])) : {}) };
  const markers = Object.entries(routeColours).map(([id, color]) =>
    `<marker id="${id}" viewBox="0 0 8 8" refX="7.8" refY="4" markerWidth="${traffic?.kind === "collaboration" ? 4 : 6}" markerHeight="${traffic?.kind === "collaboration" ? 4 : 6}" orient="auto"><path d="M0 0L8 4L0 8Z" fill="${color}"/></marker>`).join("");
  const operations = supportRoutes.length ? `<g data-aws-operational-links="true">${supportRoutes.join("")}</g>` : "";
  const activeNodes = new Set(ordered.filter(item => !quiet.has(item.index)).flatMap(item => [item.edge.from, item.edge.to]));
  const optionalNodes = hasFlows ? new Set(ordered.filter(item => quiet.has(item.index))
    .flatMap(item => [item.edge.from, item.edge.to]).filter(id => !activeNodes.has(id))) : new Set<string>();
  const cardArt = cards.map(card => optionalNodes.has(card.id)
    ? cardSvg(card).replace("<g ", '<g data-aws-operational-node="true" ') : cardSvg(card));
  const maskId = "aws-joined-zone-caption-clearance";
  const captionMask = artworkFrames.some(frame => frame.zonePeers) && labelBounds.length
    ? ` mask="url(#${maskId})"` : "";
  const captionClearance = captionMask
    ? `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">` +
      rect({ x: 0, y: 0, width, height: height }, "white", "none") +
      labelBounds.map(box => rect({ x: box.x - 2, y: box.y - 2, width: box.width + 4, height: box.height + 4 }, "black", "none")).join("") +
      "</mask>" : "";
  const frameArt = artworkFrames.map(frame => {
    const markup = frameSvg(frame, hasSubnetOverlays(input.rendererVersion), captionMask, alignSubnetHeaders);
    if (!optionalNodes.size || !["global", "region", "regional", "external", "actors"].includes(frame.boundary.kind)) return markup;
    const members = cards.filter(card => card.x >= frame.x && card.y >= frame.y &&
      card.x + card.width <= frame.x + frame.width && card.y + card.height <= frame.y + frame.height);
    return members.length && members.every(card => optionalNodes.has(card.id))
      ? markup.replace("<g ", '<g data-aws-operational-frame="true" ') : markup;
  });
  const spansDescription = frames.flatMap(frame => frame.subnetSpan ? [frame.subnetSpan.description] : []).join(". ");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" data-aws-topology="1" font-family="Arial, sans-serif"><title>${xml(graph.title)}</title><desc>${xml(graph.description)}${spansDescription ? xml(" Subnet placement. " + spansDescription + ".") : ""}${fallbackCaptions.length ? xml(" Connection details. " + fallbackCaptions.map(item => item.endpoints + ": " + item.caption).join(". ")) : ""}</desc><defs>${markers}${captionClearance}</defs>${legend}${frameArt.join("")}${awsZoneDividers(artworkFrames, [...labelBounds, ...layoutText, ...drawingCards])}${operations}${routes.join("")}${cardArt.join("")}${labels.join("")}</svg>`;
  const firstPrimary = graph.edges.find((_, index) => !quiet.has(index));
  const initial = firstPrimary && byId.get(firstPrimary.from) || drawingCards[0];
  const firstDestination = firstPrimary && byId.get(firstPrimary.to);
  const origin = initial && {
    x: initial.x + initial.width / 2,
    y: initial.y + initial.height / 2,
  };
  return {
    svg, source, width, height, connections,
    minimumReadableScale: 13 / captionSize,
    readingOrigin: origin && firstDestination ? {
      x: Math.max(origin.x, (origin.x + firstDestination.x + firstDestination.width / 2) / 2),
      y: (origin.y + firstDestination.y + firstDestination.height / 2) / 2,
    } : origin,
    url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    services: drawingCards.map(({ id, x, y, width, height }) => ({ id, x, y, width, height })),
    clarity: { ...measureDiagramClarity(labelBounds, primaryRoutes, hasFlows), ...(hasFlows ? {
      requiredLabelsInKey: fallbackCaptions.filter(item => flowHints.get(Number(item.id.slice(5)))?.required).length,
      ...(input.rendererVersion === flowPlacementRendererVersion ? { prioritizeFlowClarity: true } : {}),
    } : {}) },
  };
}

/** Keep edit geometry intact while using the same visibility on screen and export. */
export function withAwsOperationalLinks(diagram: RenderedDiagram, visible: boolean): RenderedDiagram {
  if (visible || !hasAwsOperationalLinks(diagram)) return diagram;
  const hidden = new Set([...diagram.svg.matchAll(/data-aws-operational-node="true" data-topology-node="([^"]+)"/g)].map(match => match[1]));
  const svg = diagram.svg.replace('<g data-aws-operational-links="true">', '<g data-aws-operational-links="true" visibility="hidden">')
    .replaceAll(/data-aws-operational-(?:node|frame)="true"/g, '$& visibility="hidden"');
  return { ...diagram, svg, services: diagram.services.filter(service => !hidden.has(service.id)),
    url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` };
}

export function hasAwsOperationalLinks(diagram: RenderedDiagram | null) {
  return diagram?.svg.includes('<g data-aws-operational-links="true"') ?? false;
}
