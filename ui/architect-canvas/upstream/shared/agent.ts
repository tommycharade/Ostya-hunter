import { z } from "zod";
import { workflowGraphSchema, workflowId } from "./agent-workflow.ts";
import { documentBindingSchema } from "./agent-documents.ts";

const detail = z.string().trim().min(1).max(1600);
/** A design contract, never executable authority or evidence of a passing evaluation. */
const legacyAgentBriefSchema = z.object({
  version: z.literal(1),
  purpose: detail,
  instructions: z.string().trim().min(1).max(6000),
  model: detail,
  tools: z.array(z.object({
    name: z.string().trim().min(1).max(100),
    purpose: detail,
    access: z.enum(["read", "write"]),
    scope: detail,
    approval: z.enum(["required", "not-required", "unresolved"]),
  }).strict()).max(12),
  knowledge: z.array(detail).max(12),
  memory: detail,
  humanApproval: detail,
  workflow: z.array(detail).min(1).max(12),
  evaluations: z.array(z.object({ scenario: detail, expectedOutcome: detail }).strict()).max(12),
  openQuestions: z.array(detail).max(12),
}).strict();
const capabilityDetail = z.object({
  id: workflowId, name: z.string().trim().min(1).max(100), purpose: detail,
  access: z.enum(["read", "write", "unresolved"]), scope: detail,
  approval: z.enum(["required", "not-required", "unresolved"]),
  configuration: detail,
}).strict();
export const graphAgentBriefSchema = legacyAgentBriefSchema.extend({
  version: z.literal(2),
  tools: z.array(legacyAgentBriefSchema.shape.tools.element.extend({ id: workflowId, configuration: detail })).max(12),
  skills: z.array(capabilityDetail.extend({ instructions: detail })).max(12),
  dataSources: z.array(capabilityDetail).max(12),
  workflowGraph: workflowGraphSchema,
  documentBindings:z.array(documentBindingSchema).min(1).max(4).nullable().optional(),
}).superRefine((brief, ctx) => {
  const capabilities = [...brief.tools, ...brief.skills, ...brief.dataSources];
  const ids = new Set(capabilities.map(c => c.id));
  if (ids.size !== capabilities.length) ctx.addIssue({ code: "custom", message: "Capability IDs must be globally unique." });
  const bindings=brief.documentBindings||[],boundTools=new Set<string>();
  if(new Set(bindings.map(b=>b.id)).size!==bindings.length)ctx.addIssue({code:"custom",message:"Document binding IDs must be unique."});
  if(bindings.length&&brief.tools.some(t=>t.access!=="read"))ctx.addIssue({code:"custom",message:"Bundled document agents require a read-only tool design."});
  if(bindings.length&&new Set(brief.tools.map(t=>t.name)).size!==brief.tools.length)ctx.addIssue({code:"custom",message:"Bound document tool names must be unique."});
  for(const binding of bindings){
    const connections=brief.workflowGraph.version===2?brief.workflowGraph.serviceConnections:[];
    const search=brief.tools.find(t=>t.id===binding.searchToolId),validate=brief.tools.find(t=>t.id===binding.validationToolId),source=brief.dataSources.find(d=>d.id===binding.dataSourceId);
    if(!search||!validate||!source||source.access!=="read"||source.approval!=="not-required"||search.id===validate.id||search.approval!=="not-required"||validate.approval!=="not-required"||[search.id,validate.id].some(id=>boundTools.has(id)))ctx.addIssue({code:"custom",message:"Document bindings require distinct read-only search and validation tools, a read-only source and no unresolved per-action approvals. Declare human gates on workflow nodes."});
    if(search)boundTools.add(search.id);if(validate)boundTools.add(validate.id);
    for(const capabilityId of [binding.searchToolId,binding.validationToolId,binding.dataSourceId]){
      const assigned=brief.workflowGraph.nodes.filter(n=>n.capabilityIds.includes(capabilityId));
      if(!assigned.length||brief.workflowGraph.version!==2||assigned.some(n=>n.kind==="outcome"||!connections.some(c=>c.nodeId===n.id&&c.capabilityId===capabilityId&&c.serviceNodeId===binding.hostingServiceId&&c.access==="read"&&c.approval!=="unresolved")))ctx.addIssue({code:"custom",message:"Bundled document capabilities must be assigned to working steps and connected read-only to their hosting runtime, not external storage. Resolve connection approvals."});
    }
  }
  if(bindings.length&&brief.tools.some(t=>!boundTools.has(t.id)))ctx.addIssue({code:"custom",message:"This document connector version supports only its bound search and citation-validation tools. Keep other agent integrations in a separate design."});
  for (const node of brief.workflowGraph.nodes) {
    if (brief.workflowGraph.version === 2) {
      const backedCapabilities = [...brief.tools, ...brief.dataSources].filter(c => node.capabilityIds.includes(c.id));
      for (const capability of backedCapabilities) if (!brief.workflowGraph.serviceConnections.some(c => c.nodeId === node.id && c.capabilityId === capability.id))
        ctx.addIssue({ code: "custom", message: `Declare a backing service or an unresolved service connection for ${capability.id} on ${node.id}.` });
    }
    if (node.capabilityIds.some(id => !ids.has(id))) ctx.addIssue({ code: "custom", message: `Unknown capability reference on workflow node ${node.id}.` });
  }
});
export const agentBriefSchema = z.discriminatedUnion("version", [legacyAgentBriefSchema, graphAgentBriefSchema]);
export type GraphAgentBrief = z.infer<typeof graphAgentBriefSchema>;
export function workflowCapabilities(brief: GraphAgentBrief) {
  return [
    ...brief.tools.map(c => ({ ...c, kind: "Tool" as const })),
    ...brief.skills.map(c => ({ ...c, kind: "Declared skill" as const })),
    ...brief.dataSources.map(c => ({ ...c, kind: "Data source" as const })),
  ];
}
export function inspectWorkflowNode(brief: GraphAgentBrief, nodeId: string) {
  const node = brief.workflowGraph.nodes.find(n => n.id === nodeId);
  return node ? { node, capabilities: workflowCapabilities(brief).filter(c => node.capabilityIds.includes(c.id)) } : null;
}
export function unassignedWorkflowCapabilities(brief: GraphAgentBrief) {
  const assigned = new Set(brief.workflowGraph.nodes.flatMap(n => n.capabilityIds));
  return workflowCapabilities(brief).filter(c => !assigned.has(c.id));
}
export type AgentBrief = z.infer<typeof agentBriefSchema>;
export const projectKindSchema = z.enum(["architecture", "agent"]);
/** User-selected change scope, separate from model-authored design output. */
export const agentDesignChangeSchema = z.object({
  baseRevisionId: z.string().uuid(),
  createWorkflowGraph: z.literal(true).optional(),
  documentBindings: z.array(documentBindingSchema).max(4).nullable().optional(),
}).strict();
export type AgentDesignChange = z.infer<typeof agentDesignChangeSchema>;

export function validateAgentDesignChangeBase(change: AgentDesignChange | undefined, revisionId: string, kind?: string) {
  if (change && (kind !== "agent" || change.baseRevisionId !== revisionId))
    throw new Error("The agent change belongs to another revision. Select the latest design and prepare the change again.");
}
export function validateProtectedAgentTransition(previous: AgentBrief | null | undefined, next: AgentBrief, change?: AgentDesignChange) {
  validateAgentWorkflowTransition(previous, next);
  if (previous?.version === 1 && next.version === 2 && !change?.createWorkflowGraph)
    throw new Error("Use Create workflow graph in chat to explicitly create a graph in a new revision. The text workflow is unchanged.");
  const bindings = (brief: AgentBrief | null | undefined) => brief?.version === 2 ? brief.documentBindings || [] : [];
  const canonical = (value: ReturnType<typeof bindings>) => JSON.stringify([...value].sort((a,b) => a.id.localeCompare(b.id)));
  const expected = change?.documentBindings !== undefined ? change.documentBindings || [] : bindings(previous);
  if (previous && canonical(bindings(next)) !== canonical(expected))
    throw new Error("The document connections changed outside the selected change scope. Use Connected documents to prepare the exact connector change; your previous revision is unchanged.");
  if (!previous && change?.documentBindings !== undefined && canonical(bindings(next)) !== canonical(expected))
    throw new Error("The generated document connections do not match the selected snapshot.");
}

/** New authoring/execution gate. Historical briefs remain readable without migration. */
export function validateAgentExecutionDesign(brief: AgentBrief) {
  if (new Set(brief.tools.map(t => t.name)).size !== brief.tools.length)
    throw new Error("Tool names must be unique. Rename duplicate tools in a new design revision before generating or evaluating this agent.");
  if (brief.version === 2) for (const node of brief.workflowGraph.nodes) {
    if (node.kind === "outcome" && brief.tools.some(t => node.capabilityIds.includes(t.id)))
      throw new Error(`Outcome ${node.id} cannot execute tools. Assign the tool to a working step before this outcome in a new revision.`);
  }
}

/** Controller gate: new designs include a full map; text-only history can remain text-only. */
export function validateAgentWorkflowTransition(previous: AgentBrief | null | undefined, next: AgentBrief) {
  validateAgentExecutionDesign(next);
  if (previous?.version !== 1 && next.version !== 2)
    throw new Error("The agent design requires a complete workflow graph. Your previous revision is unchanged.");
  if ((!previous || (previous.version === 2 && previous.workflowGraph.version === 2)) && (next.version !== 2 || next.workflowGraph.version !== 2))
    throw new Error("The agent design requires a complete workflow with service connections. Your previous revision is unchanged.");
}
