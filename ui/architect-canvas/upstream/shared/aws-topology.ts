import { z } from "zod";
import type { ArchitectureDiagram } from "./infrastructure/diagrams.ts";
import type { EnterpriseContext } from "./enterprise.ts";
import { resolveServiceIdentity } from "./service-identity.ts";
import type { ServiceSubject } from "./service-identity.ts";

const id = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const kinds = ["external", "unplaced", "account", "global", "region", "vpc", "az", "subnet", "regional"] as const;
const resourceIcons = {
  "internet-gateway": ["virtual-private-cloud"],
  "nat-gateway": ["virtual-private-cloud"],
  "gateway-endpoint": ["virtual-private-cloud"],
  "application-load-balancer": ["elb"],
  "ecs-task": ["ecs", "fargate"],
  "s3-bucket": ["s3"],
  "sns-topic": ["sns"],
  "sqs-queue": ["sqs"],
} as const;
const tiers = ["public", "private-app", "private-data", "other"] as const;
export const awsFlowRoles = [
  "request", "response", "data", "event", "decision", "failure", "egress", "configuration", "dependency",
] as const;
export const awsFlowPresentationGuidance = "Use short consistent journey names and visible action captions of roughly two to five words. Captions contain only their action. Keep the full evidence labels on the graph edges.";
export const awsPresentationSchema = z.object({
  flows: z.array(z.object({
    edgeIndex: z.number().int().min(0).max(95),
    from: id,
    to: id,
    journey: z.string().trim().min(1).max(32),
    role: z.enum(awsFlowRoles),
    caption: z.string().trim().min(1).max(44),
    required: z.boolean(),
  }).strict()).max(96),
  nodes: z.array(z.object({
    nodeId: id,
    label: z.string().trim().min(1).max(45),
    kind: z.enum(["person", "device", "system", "decision"]).nullable(),
    workflow: id.nullable(),
  }).strict()).max(48),
  references: z.array(z.object({
    nodeId: id,
    capabilityId: z.string().uuid(),
    providerServiceId: id.nullable(),
  }).strict()).max(20),
}).strict();
export type AwsFlow = z.infer<typeof awsPresentationSchema>["flows"][number];

export const awsTopologySchema = z.object({
  version: z.literal(1),
  boundaries: z.array(z.object({
    id,
    parentId: id.nullable(),
    kind: z.enum(kinds),
    label: z.string().trim().min(1).max(80),
    tier: z.enum(tiers).nullable(),
  }).strict()).min(1).max(40),
  placements: z.array(z.object({
    nodeId: id,
    boundaryId: id,
    spans: z.array(id).max(8),
    resourceIcon: z.enum(Object.keys(resourceIcons) as [keyof typeof resourceIcons, ...(keyof typeof resourceIcons)[]]).nullable(),
    status: z.enum(["proposed", "planned", "observed"]),
    notes: z.array(z.string().trim().min(1).max(100)).max(3),
  }).strict()).min(2).max(48),
  supportingEdges: z.array(z.number().int().min(0).max(95)).max(96),
  presentation: awsPresentationSchema.nullish(),
}).strict();
export type AwsTopology = z.infer<typeof awsTopologySchema>;
export type AwsBoundary = AwsTopology["boundaries"][number];
export type AwsPlacement = AwsTopology["placements"][number];

export function isReservedAwsSubnet(boundary: AwsBoundary) {
  return boundary.kind === "subnet" && /\breserved\b/i.test(boundary.label);
}

/** Direct placement and subnet attachments both make a subnet part of the design. */
export function placedAwsSubnets(topology: AwsTopology) {
  return new Set(topology.placements.flatMap(placement => [placement.boundaryId, ...placement.spans]));
}

export function generatedAwsPlacementIssues(topology: AwsTopology, services: readonly ServiceSubject[]) {
  const used = placedAwsSubnets(topology);
  const boundaries = new Map(topology.boundaries.map(boundary => [boundary.id, boundary]));
  const byNode = new Map(services.map(service => [service.nodeId, service]));
  const issues = topology.boundaries.filter(boundary => boundary.kind === "subnet" &&
    !used.has(boundary.id) && !isReservedAwsSubnet(boundary))
    .map(boundary => `Subnet ${boundary.id} has no placement or attachment. Include it only if explicitly reserved, with a Reserved label.`);
  for (const placement of topology.placements) {
    const service = byNode.get(placement.nodeId);
    const isNat = placement.resourceIcon === "nat-gateway" ||
      (service && /\bNAT gateway\b/i.test(service.label) &&
        resolveServiceIdentity(service, "AWS").serviceKey === "virtual-private-cloud");
    if (!isNat) continue;
    const home = boundaries.get(placement.boundaryId);
    if (home?.kind === "unplaced" || home?.kind === "external") continue;
    if (home?.kind !== "subnet" && !(home?.kind === "vpc" && placement.spans.length === 1))
      issues.push(`NAT gateway ${placement.nodeId} needs one subnet per gateway. Use unresolved placement if the subnet is unknown.`);
  }
  return issues;
}

const parentKind: Record<AwsBoundary["kind"], AwsBoundary["kind"] | null> = {
  external: null, unplaced: null, account: null, global: "account",
  region: "account", vpc: "region", az: "vpc", subnet: "az", regional: "region",
};

const knownRegional = new Set(["s3", "lambda", "sns", "sqs", "dynamodb", "ecs", "fargate",
  "rds", "aurora", "elb", "ec2", "api-gateway", "cognito", "cloudwatch", "eventbridge",
  "secrets-manager", "kms", "elastic-container-registry"]);
function regionalInGlobal(topology: AwsTopology, services: readonly ServiceSubject[]) {
  const globals = new Set(topology.boundaries.filter(boundary => boundary.kind === "global").map(boundary => boundary.id));
  const definitions = new Map(services.map(service => [service.nodeId, service]));
  return topology.placements.filter(placement => {
    if (!globals.has(placement.boundaryId)) return false;
    const service = definitions.get(placement.nodeId);
    if (!service) return false;
    if (/Lambda@Edge|multi.region access point/i.test([service.label, service.role].join(" "))) return false;
    return knownRegional.has(resolveServiceIdentity(service, "AWS").serviceKey || "");
  });
}

/** A logical edge flow can target a regional service. Correct its location
 * only when the account already has one unambiguous Region in this revision. */
export function normalizeAwsGlobalPlacements(topology: AwsTopology, services: readonly ServiceSubject[]): AwsTopology {
  const misplaced = new Set(regionalInGlobal(topology, services).map(placement => placement.nodeId));
  if (!misplaced.size) return topology;
  return { ...topology, placements: topology.placements.map(placement => {
    if (!misplaced.has(placement.nodeId)) return placement;
    const accountId = topology.boundaries.find(boundary => boundary.id === placement.boundaryId)?.parentId;
    const regions = topology.boundaries.filter(boundary => boundary.kind === "region" && boundary.parentId === accountId);
    return regions.length === 1 ? { ...placement, boundaryId: regions[0].id } : placement;
  }) };
}

/** Presentation hints may be discarded without changing a generated design's topology. */
export function normalizeGeneratedAwsTopology(topology: AwsTopology, graph: ArchitectureDiagram, services: readonly ServiceSubject[]): AwsTopology {
  const normalized = normalizeAwsGlobalPlacements(topology, services);
  const icons = new Map(graph.nodes.map(node => [node.id, node.icon]));
  const { presentation, ...rest } = normalized;
  const distinct = <T, K>(items: readonly T[], getKey: (item: T) => K) =>
    [...new Map(items.map(item => [getKey(item), item])).values()];
  return {
    ...rest,
    ...(presentation ? { presentation: {
      flows: distinct(presentation.flows.filter(hint => {
        const edge = graph.edges[hint.edgeIndex];
        return edge?.from === hint.from && edge.to === hint.to;
      }), hint => hint.edgeIndex),
      nodes: distinct(presentation.nodes.filter(hint => icons.has(hint.nodeId)).map(hint => ({
        ...hint,
        kind: icons.get(hint.nodeId) ? null : hint.kind,
        workflow: hint.kind === "decision" && hint.workflow && icons.get(hint.workflow) === "step-functions" ? hint.workflow : null,
      })), hint => hint.nodeId),
      references: distinct(presentation.references.filter(hint => icons.has(hint.nodeId) && !icons.get(hint.nodeId)), hint => hint.nodeId),
    } } : {}),
    supportingEdges: [...new Set(normalized.supportingEdges.filter(index => index < graph.edges.length))],
    placements: normalized.placements.map(placement => {
      if (!placement.resourceIcon) return placement;
      const compatible: readonly string[] = resourceIcons[placement.resourceIcon];
      const icon = icons.get(placement.nodeId);
      return icon && compatible.includes(icon) ? placement : { ...placement, resourceIcon: null };
    }),
  };
}

export function awsTopologyIssues(topology: AwsTopology, graph: ArchitectureDiagram, services: readonly ServiceSubject[] = []): string[] {
  const issues: string[] = [];
  const boundary = new Map(topology.boundaries.map(item => [item.id, item]));
  const nodeIds = new Set(graph.nodes.map(node => node.id));
  if (boundary.size !== topology.boundaries.length) issues.push("AWS boundary IDs must be unique.");
  for (const item of topology.boundaries) {
    const parent = item.parentId === null ? null : boundary.get(item.parentId);
    if ((parent === null ? null : parent?.kind) !== parentKind[item.kind])
      issues.push(`AWS boundary ${item.id} has an invalid parent for ${item.kind}.`);
    if ((item.kind === "subnet") !== (item.tier !== null))
      issues.push(`AWS boundary ${item.id} must declare a tier only for a subnet.`);
  }
  const placements = new Set(topology.placements.map(item => item.nodeId));
  if (placements.size !== topology.placements.length || placements.size !== nodeIds.size || [...placements].some(id => !nodeIds.has(id)))
    issues.push("AWS topology must place every saved resource exactly once.");
  for (const placement of topology.placements) {
    const home = boundary.get(placement.boundaryId);
    if (placement.resourceIcon) {
      const node = graph.nodes.find(candidate => candidate.id === placement.nodeId);
      const compatible: readonly string[] = resourceIcons[placement.resourceIcon];
      if (!node?.icon || !compatible.includes(node.icon))
        issues.push(`AWS resource ${placement.nodeId} has an incompatible resource icon.`);
    }
    if (!home) issues.push(`AWS resource ${placement.nodeId} has an unknown boundary.`);
    if (!placement.spans.length) continue;
    const subnets = placement.spans.map(id => boundary.get(id));
    if (home?.kind !== "vpc" || new Set(placement.spans).size !== subnets.length ||
      subnets.some(subnet => subnet?.kind !== "subnet" || boundary.get(subnet.parentId!)?.parentId !== home.id))
      issues.push(`AWS resource ${placement.nodeId} must span distinct subnets in its own VPC.`);
  }
  for (const placement of regionalInGlobal(topology, services))
    issues.push(`Regional resource ${placement.nodeId} needs an explicit Region placement.`);
  if (new Set(topology.supportingEdges).size !== topology.supportingEdges.length ||
    topology.supportingEdges.some(index => index >= graph.edges.length))
    issues.push("AWS supporting connections must reference unique saved graph edges.");
  if (topology.presentation) {
    const { flows, nodes, references } = topology.presentation;
    if (new Set(flows.map(flow => flow.edgeIndex)).size !== flows.length || flows.some(flow => {
      const edge = graph.edges[flow.edgeIndex];
      return edge?.from !== flow.from || edge?.to !== flow.to;
    })) issues.push("AWS presentation flows must match unique saved directed edges.");
    for (const entries of [nodes, references]) {
      if (new Set(entries.map(entry => entry.nodeId)).size !== entries.length ||
          entries.some(entry => !nodeIds.has(entry.nodeId))) issues.push("AWS presentation nodes must match saved node IDs.");
    }
  }
  return issues;
}

/** Account placement in a frozen inventory takes precedence over diagram labels. */
export function topologyMatchesAccounts(topology: AwsTopology, enterprise: EnterpriseContext): boolean {
  const boundaries = new Map(topology.boundaries.map(item => [item.id, item]));
  const mapped = new Map<string, string>();
  const used = new Set<string>();
  for (const placement of topology.placements) {
    let root = boundaries.get(placement.boundaryId);
    for (let depth = 0; root?.parentId && depth < 8; depth++) root = boundaries.get(root.parentId);
    const owned = enterprise.placements[placement.nodeId];
    if (!owned || owned === "external") {
      if (root?.kind !== (owned ? "external" : "unplaced")) return false;
      continue;
    }
    if (root?.kind !== "account" || !enterprise.ownedAccountIds.includes(owned)) return false;
    const bound = mapped.get(root.id);
    if (bound === owned) continue;
    if (bound || used.has(owned)) return false;
    mapped.set(root.id, owned);
    used.add(owned);
  }
  return true;
}

export type AwsPlacementReview = { nodeId: string; assignedTo: string };

/** Keep the authored geometry for placements consistent with the frozen
 * inventory. Disagreements move to a display-only review area. */
export function reviewAwsTopology(topology: AwsTopology, enterprise: EnterpriseContext) {
  const boundaries = new Map(topology.boundaries.map(boundary => [boundary.id, boundary]));
  const roots = new Map(topology.placements.map(placement => {
    let root = boundaries.get(placement.boundaryId);
    for (let depth = 0; root?.parentId && depth < 8; depth++) root = boundaries.get(root.parentId);
    return [placement.nodeId, root] as const;
  }));
  const accounts = new Map(enterprise.accounts.filter(account => enterprise.ownedAccountIds.includes(account.id)).map(account => [account.id, account.name]));
  const byRoot = new Map<string, Map<string, number>>();
  for (const { nodeId } of topology.placements) {
    const root = roots.get(nodeId);
    const assigned = enterprise.placements[nodeId];
    if (root?.kind !== "account" || !assigned || !accounts.has(assigned)) continue;
    const votes = byRoot.get(root.id) || new Map<string, number>();
    votes.set(assigned, (votes.get(assigned) || 0) + 1);
    byRoot.set(root.id, votes);
  }
  const proposals = [...byRoot].flatMap(([root, votes]) => {
    const label = boundaries.get(root)?.label.trim().toLowerCase();
    const namedAccounts = [...accounts].filter(([, name]) => name.trim().toLowerCase() === label);
    if (namedAccounts.length === 1) {
      const [account] = namedAccounts[0];
      return [{ root, account, count: votes.get(account) || 0, named: true }];
    }
    const ranked = [...votes].map(([account, count]) => ({ account, count, named: false }))
      .sort((a, b) => b.count - a.count);
    const [first, second] = ranked;
    return first && (!second || first.count > second.count) ? [{ root, ...first }] : [];
  });
  const mappings = new Map(proposals.filter(proposal => !proposals.some(other =>
    other.root !== proposal.root && other.account === proposal.account &&
    (Number(other.named) > Number(proposal.named) || other.named === proposal.named && other.count >= proposal.count),
  )).map(proposal => [proposal.root, proposal.account]));

  let reviewId = "account_placement_review";
  while (boundaries.has(reviewId)) reviewId += "_";
  const reviews: AwsPlacementReview[] = [];
  const placements = topology.placements.map(placement => {
    const root = roots.get(placement.nodeId);
    const assigned = enterprise.placements[placement.nodeId];
    const agrees = (assigned === "external" && root?.kind === "external") ||
      (!assigned && root?.kind === "unplaced") ||
      (assigned && root?.kind === "account" && mappings.get(root.id) === assigned);
    if (agrees) return placement;
    const assignedTo = assigned === "external" ? "External dependency" : accounts.get(assigned || "") || "Account unresolved";
    reviews.push({ nodeId: placement.nodeId, assignedTo });
    return { ...placement, boundaryId: reviewId, spans: [], notes: ["Account placement needs review.", assignedTo] };
  });

  const displayBoundaries = topology.boundaries.filter(boundary => {
    let root = boundary;
    for (let depth = 0; root.parentId && depth < 8; depth++) {
      const parent = boundaries.get(root.parentId);
      if (!parent) return false;
      root = parent;
    }
    return root.kind !== "account" || mappings.has(root.id);
  }).map(boundary => ({
    ...boundary, label: accounts.get(mappings.get(boundary.id) || "") || boundary.label,
  }));
  if (reviews.length)
    displayBoundaries.push({ id: reviewId, parentId: null, kind: "unplaced", label: "Account placement needs review", tier: null });
  return { topology: { ...topology, boundaries: displayBoundaries, placements }, reviews };
}
