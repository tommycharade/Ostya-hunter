import type { ArchitectDesign } from "./architecture.ts";

type Node = [id: string, label: string, icon: ArchitectDesign["graph"]["nodes"][number]["icon"], group: string | null, role: string, description: string, review: string];
type Edge = [from: string, to: string, label: string];

export function starter(id: string, title: string, summary: string, assumptions: string[], groups: [string, string][], nodes: Node[], edges: Edge[]): ArchitectDesign {
  return {
    graph: {
      id, title, description: summary, direction: "LR",
      groups: groups.map(([id, label]) => ({ id, label })),
      nodes: nodes.map(([id, label, icon, group]) => ({ id, label, icon, group })),
      edges: edges.map(([from, to, label]) => ({ from, to, label })),
    },
    summary,
    assumptions: ["This is an illustrative starting point; adapt it to your requirements before implementation.", ...assumptions],
    services: nodes.map(([nodeId, , , , role, description, review]) => ({ nodeId, role, description, review })),
  };
}
