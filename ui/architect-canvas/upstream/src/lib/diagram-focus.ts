import type { ServiceId } from "./service-details.ts";

export type DiagramEdge = { id: string; from: string; to: string; graphIndex?:number };

// Mermaid routes some connectors to tier boundaries. Resolve those boundaries
// to the actual services they represent, without treating standby as a writer.
export function getDiagramFocus(
  selected: ServiceId,
  nodes: string[],
  edges: DiagramEdge[],
  connection?: {from:string;to:string;occurrence:number},
) {
  if (!nodes.includes(selected)) return null;
  if (connection) {
    const order=(edge:DiagramEdge)=>edge.graphIndex??Number(edge.id.match(/_(\d+)$/)?.[1]||0);
    const candidates=edges.filter(e=>e.from===connection.from&&e.to===connection.to).sort((a,b)=>order(a)-order(b));
    const edge=candidates[connection.occurrence];
    if(!edge)return null;
    return {nodes:new Set([edge.from,edge.to]),edges:new Set([edge.id])};
  }
  const members = (id: string) =>
    (nodes.includes(id) ? [id] : id === "apps"
      ? ["appa", "appb"]
      : id === "data"
        ? ["primary"]
        : [id]
    ).filter((node) => nodes.includes(node));
  const focusedNodes = new Set<string>([selected]);
  const focusedEdges = new Set<string>();
  for (const edge of edges) {
    const from = members(edge.from);
    const to = members(edge.to);
    if (!from.includes(selected) && !to.includes(selected)) continue;
    focusedEdges.add(edge.id);
    // A shared tier connector doesn't make parallel peers direct neighbors.
    (from.includes(selected) ? to : from).forEach((id) => focusedNodes.add(id));
  }
  return { nodes: focusedNodes, edges: focusedEdges };
}
