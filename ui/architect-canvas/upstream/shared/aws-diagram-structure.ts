import type { AwsTopology } from "./aws-topology.ts";
import type { ArchitectureDiagram } from "./infrastructure/diagrams.ts";

const displayName = (label: string) => label.toLowerCase()
  .replace(/\bapplication\b/g, "app").replace(/[^a-z0-9]+/g, " ").trim();

const scopeDescription = /^(?:contains?(?: .+)?|hosts?(?: .+)?|attached(?: to .+)?|(?:[a-z]+ )?attachment|(?:worker|subnet) placement|public egress subnet|private ALB|private tasks)$/i;

/** A scope drawn twice is safe to fold when the node names its own boundary
 * and every incident arrow only describes the same structured membership. */
export function duplicateAwsScopeNodes(graph: ArchitectureDiagram, topology: AwsTopology) {
  const homes = new Map(topology.placements.map(p => [p.nodeId, p]));
  const frames = new Map(topology.boundaries.map(b => [b.id, b]));
  const candidates = new Map(graph.nodes.flatMap(node => {
    const placement = homes.get(node.id);
    const frame = placement && frames.get(placement.boundaryId);
    return frame && ["vpc", "az", "subnet"].includes(frame.kind) &&
      !placement.resourceIcon && !placement.spans.length &&
      (!node.icon || node.icon === "virtual-private-cloud") &&
      displayName(node.label) === displayName(frame.label) ? [[node.id, frame.id] as const] : [];
  }));
  const contains = (parent: string, child?: string) => {
    for (let depth = 0; child && depth < 8; depth++) {
      if (child === parent) return true;
      child = frames.get(child)?.parentId ?? undefined;
    }
    return false;
  };
  return [...candidates].filter(([id, frame]) => graph.edges.every(edge => {
    const peer = edge.from === id ? edge.to : edge.to === id ? edge.from : undefined;
    if (!peer) return true;
    const neighbour = homes.get(peer);
    return scopeDescription.test(edge.label) && !!neighbour &&
      (contains(frame, neighbour.boundaryId) || neighbour.spans.includes(frame) ||
        !!candidates.get(peer) && contains(neighbour.boundaryId, frame));
  })).map(([id]) => id);
}

export function foldAwsScopeNodes(graph: ArchitectureDiagram, topology: AwsTopology, protectedNodes: ReadonlySet<string>) {
  const removed = new Set(duplicateAwsScopeNodes(graph, topology).filter(id => !protectedNodes.has(id)));
  if (!removed.size) return;
  const nodes = graph.nodes.filter(node => !removed.has(node.id));
  const indexes = new Map<number, number>();
  const edges = graph.edges.filter((edge, index) => {
    if (removed.has(edge.from) || removed.has(edge.to)) return false;
    indexes.set(index, indexes.size);
    return true;
  });
  if (nodes.length < 2 || edges.length < 1) return;
  const presentation = topology.presentation;
  return {
    graph: { ...graph, nodes, edges },
    topology: {
      ...topology,
      placements: topology.placements.filter(p => !removed.has(p.nodeId)),
      supportingEdges: topology.supportingEdges.flatMap(index => indexes.has(index) ? [indexes.get(index)!] : []),
      ...(presentation ? { presentation: {
        flows: presentation.flows.flatMap(flow => indexes.has(flow.edgeIndex)
          ? [{ ...flow, edgeIndex: indexes.get(flow.edgeIndex)! }] : []),
        nodes: presentation.nodes.filter(node => !removed.has(node.nodeId)),
        references: presentation.references.filter(ref => !removed.has(ref.nodeId)),
      } } : {}),
    },
    removed,
    indexes,
  };
}
