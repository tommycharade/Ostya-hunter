import { z } from "zod";

export const workflowId = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const detail = z.string().trim().min(1).max(1600);
export const workflowServiceConnectionSchema = z.object({
  id: workflowId, nodeId: workflowId, serviceNodeId: workflowId.nullable(),
  capabilityId: workflowId.nullable(), label: z.string().trim().min(1).max(100),
  purpose: detail, access: z.enum(["read", "write", "invoke", "unresolved"]),
  scope: detail, approval: z.enum(["required", "not-required", "unresolved"]),
  configuration: detail,
}).strict();
const workflowGraphObject = z.object({
  version: z.literal(1),
  entryNodeId: workflowId,
  nodes: z.array(z.object({
    id: workflowId, label: z.string().trim().min(1).max(100),
    kind: z.enum(["step", "decision", "approval", "outcome"]),
    purpose: detail, inputs: z.array(detail).max(12), outputs: z.array(detail).max(12),
    capabilityIds: z.array(workflowId).max(36),
    approval: z.enum(["required", "not-required", "unresolved"]),
    unresolved: z.array(detail).max(12),
  }).strict()).min(1).max(24),
  edges: z.array(z.object({
    id: workflowId, from: workflowId, to: workflowId,
    label: z.string().trim().max(100),
    // A bounded return edge is design intent, never runtime enforcement.
    maxTraversals: z.number().int().min(1).max(100).nullable(),
  }).strict()).max(40),
}).strict();
export const workflowGraphSchema = z.union([
  workflowGraphObject.extend({ version: z.literal(1) }),
  workflowGraphObject.extend({ version: z.literal(2), serviceConnections: z.array(workflowServiceConnectionSchema).max(48) }),
]).superRefine((graph, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  if (graph.version === 2) {
    if (new Set(graph.serviceConnections.map(c => c.id)).size !== graph.serviceConnections.length) issue("Service connection IDs must be unique.");
    for (const connection of graph.serviceConnections) {
      const node = nodes.get(connection.nodeId);
      if (!node) issue("Service connections must reference a workflow node.");
      if (connection.capabilityId !== null && !node?.capabilityIds.includes(connection.capabilityId)) issue("Service connection capability must be assigned to its workflow step.");
    }
  }
  if (nodes.size !== graph.nodes.length) issue("Workflow node IDs must be unique.");
  if (new Set(graph.edges.map(edge => edge.id)).size !== graph.edges.length) issue("Workflow edge IDs must be unique.");
  if (!nodes.has(graph.entryNodeId)) issue("Workflow entry must reference a declared node.");
  for (const node of graph.nodes) {
    if (new Set(node.capabilityIds).size !== node.capabilityIds.length) issue("A node cannot repeat capability references.");
    if (node.kind === "approval" && node.approval !== "required") issue("Approval gates must declare required approval.");
    if (node.kind === "outcome" && graph.edges.some(edge => edge.from === node.id)) issue("Outcomes cannot have outgoing connections.");
  }
  for (const edge of graph.edges) if (!nodes.has(edge.from) || !nodes.has(edge.to)) issue("Workflow edges must reference declared nodes.");
  const reachable = new Set<string>();
  const visit = (id: string) => { if (reachable.has(id)) return; reachable.add(id); graph.edges.filter(e => e.from === id).forEach(e => visit(e.to)); };
  visit(graph.entryNodeId);
  if (graph.nodes.some(n => !reachable.has(n.id))) issue("Every workflow node must be reachable from entry.");
  if (!graph.nodes.some(n => n.kind === "outcome")) issue("Declare at least one workflow outcome.");
  // Removing explicitly bounded edges must leave a DAG. This catches nested/unbounded cycles too.
  const active = new Set<string>(), done = new Set<string>();
  const cyclic = (id: string): boolean => {
    if (active.has(id)) return true;
    if (done.has(id)) return false;
    active.add(id);
    const cycle = graph.edges.filter(e => e.from === id && e.maxTraversals === null).some(e => cyclic(e.to));
    active.delete(id); done.add(id); return cycle;
  };
  if (graph.nodes.some(n => cyclic(n.id))) issue("Every workflow cycle requires an explicitly bounded return edge.");
  for (const start of graph.nodes) {
    const seen = new Set<string>();
    const reachesOutcome = (id: string): boolean => {
      if (seen.has(id)) return false;
      seen.add(id);
      return nodes.get(id)?.kind === "outcome" || graph.edges.filter(e => e.from === id).some(e => reachesOutcome(e.to));
    };
    if (!reachesOutcome(start.id)) { issue("Every workflow step must have a path to an outcome."); break; }
  }
});
export type WorkflowGraph = z.infer<typeof workflowGraphSchema>;
export type WorkflowNode = WorkflowGraph["nodes"][number];
export type WorkflowServiceConnection = z.infer<typeof workflowServiceConnectionSchema>;
export type WorkflowPathStatus="passed"|"failed"|"not_assessed"|"untested";
export type WorkflowEvaluationStyles={nodes:Record<string,WorkflowPathStatus>;edges:Record<string,WorkflowPathStatus>};
export function workflowRenderNodeId(graph: WorkflowGraph, id: string) { return graph.version === 2 ? `w_${id}` : id; }
export function workflowServiceConnections(graph: WorkflowGraph, nodeId?: string) {
  return graph.version === 2 ? graph.serviceConnections.filter(c => nodeId === undefined || c.nodeId === nodeId) : [];
}
export type WorkflowCloudNode = { id: string; label: string };
export function resolveWorkflowServiceConnections(graph: WorkflowGraph, cloudNodes: readonly WorkflowCloudNode[], nodeId?: string) {
  return workflowServiceConnections(graph, nodeId).map(connection => {
    const service = cloudNodes.find(n => n.id === connection.serviceNodeId) ?? null;
    if (connection.serviceNodeId !== null && !service) throw new Error("A workflow service connection references a service outside this saved cloud design.");
    return { ...connection, service };
  });
}

// Only controller-owned syntax enters Mermaid. Labels cannot introduce markup, directives or links.
function quote(value: string) {
  const replacements: Record<string, string> = { '"': "”", "<": "‹", ">": "›", "|": "¦", "#": "＃", "&": "＆", "\\": "/" };
  return '"' + value.replace(/\s+/g, " ").replace(/["<>|#&\\]/g, c => replacements[c]) + '"';
}
export function compileWorkflowMermaid(input: WorkflowGraph, direction: "LR" | "TB" = "LR", cloudNodes: readonly WorkflowCloudNode[] = [], resolveIcon?: (service: WorkflowCloudNode) => string | undefined, evaluation?:WorkflowEvaluationStyles) {
  const graph = workflowGraphSchema.parse(input);
  const nodeId = (id: string) => `n_${workflowRenderNodeId(graph, id)}`;
  const connections = resolveWorkflowServiceConnections(graph, cloudNodes);
  const palette={passed:{label:"✓ Passed path",stroke:"#34765f",fill:"#edf7f1",dash:"0",width:3},failed:{label:"× Failed path",stroke:"#bb4054",fill:"#fff0f2",dash:"0",width:4},not_assessed:{label:"? Not assessed",stroke:"#91651c",fill:"#fff8e9",dash:"4 3",width:3},untested:{label:"– Untested",stroke:"#718096",fill:"#f6f7fa",dash:"6 4",width:2}};
  const state=(value:WorkflowPathStatus|undefined):WorkflowPathStatus=>value&&Object.hasOwn(palette,value)?value:"untested";
  const serviceImage = (service: WorkflowCloudNode | null) => {
    const image = service && resolveIcon?.(service);
    if (image && (!/^data:image\/(?:svg\+xml|png);base64,[A-Za-z0-9+/]+=*$/.test(image) || image.length > 262144))
      throw new Error("Workflow icons must be bounded, embedded catalogue or saved service images.");
    return image || undefined;
  };
  return [`flowchart ${direction}`,
    ...graph.nodes.map(node => {
      const label = quote(node.label+(evaluation?" · "+palette[state(evaluation.nodes[node.id])].label:""));
      return `${nodeId(node.id)}${node.kind === "decision" ? `{${label}}` : node.kind === "approval" ? `[[${label}]]` : node.kind === "outcome" ? `([${label}])` : `[${label}]`}`;
    }),
    "classDef step fill:#f0edf9,stroke:#8974db,color:#283246",
    "classDef decision fill:#ffffff,stroke:#7560cf,color:#283246",
    "classDef approval fill:#f1f2f7,stroke:#657084,color:#283246",
    "classDef outcome fill:#ffffff,stroke:#657084,color:#283246",
    ...graph.nodes.map(node => `class ${nodeId(node.id)} ${node.kind}`),
    ...(evaluation?Object.entries(palette).map(([key,p])=>`classDef evaluation_${key} fill:${p.fill},stroke:${p.stroke},color:#283246,stroke-width:${p.width}px,stroke-dasharray:${p.dash}`):[]),
    ...(evaluation?graph.nodes.map(node=>`class ${nodeId(node.id)} evaluation_${state(evaluation.nodes[node.id])}`):[]),
    ...(graph.version === 2 ? ["classDef service fill:#ffffff,stroke:#657084,color:#283246,stroke-dasharray:4 3", ...(resolveIcon ? ["classDef serviceIcon fill:transparent,stroke:transparent,color:#283246"] : [])] : []),
    ...connections.flatMap(c => {
      const image = serviceImage(c.service);
      const label = quote(c.service ? `${c.service.label} (${c.access})` : `${c.label} (service unresolved)`);
      return [
        image ? `n_s_${c.id}@{ img: "${image}", label: ${label}, pos: "b", h: 58, constraint: "on" }` : `n_s_${c.id}[${label}]`,
        `class n_s_${c.id} ${image ? "serviceIcon" : "service"}`,
        `${nodeId(c.nodeId)} -. ${quote(c.label)} .-> n_s_${c.id}`,
      ];
    }),
    ...graph.edges.map(edge => {
      const label = [edge.label, edge.maxTraversals === null ? "" : `max ${edge.maxTraversals} returns`,evaluation?palette[state(evaluation.edges[edge.id])].label:""].filter(Boolean).join("; ");
      return `${nodeId(edge.from)} ${evaluation?`e_${edge.id}@`:""}-->${label ? `|${quote(label)}|` : ""} ${nodeId(edge.to)}`;
    }),
    ...(evaluation?graph.edges.map((edge,index)=>{const p=palette[state(evaluation.edges[edge.id])];return `linkStyle ${connections.length+index} stroke:${p.stroke},stroke-width:${p.width}px,stroke-dasharray:${p.dash}`;}):[]),
  ].join("\n");
}
