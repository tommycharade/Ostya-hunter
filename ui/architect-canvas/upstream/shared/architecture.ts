import {capabilityProposalSchema} from './enterprise.ts';
import { costDecisionsSchema } from "./cost-chat.ts";
import { z } from "zod";
import { architectureGraphSchema, diagramSchema, iconProvider } from "./infrastructure/diagrams.ts";
import { awsPresentationSchema, awsTopologyIssues, awsTopologySchema, generatedAwsPlacementIssues, normalizeGeneratedAwsTopology } from "./aws-topology.ts";
import { foldAwsScopeNodes } from "./aws-diagram-structure.ts";
import { awsDesignRequirementsSchema, checkAwsDesignRequirements } from "./aws-design-requirements.ts";
import type { DocumentationReview, ModelIdentity, Usage } from "./infrastructure/types.ts";
import type { ArchitecturalProfile } from "./architectural-profiles.ts";
import { agentBriefSchema,graphAgentBriefSchema } from "./agent.ts";
import {DOCUMENT_HOST_ICONS,documentBindingSchema} from "./agent-documents.ts";
import { customServiceBindingsSchema, customServicesSchema } from "./custom-services.ts";
import {costUsageConfirmationsSchema} from "./cost-confirmations.ts";
import { awsTechnicalFactsSchema, vpcOriginFactsSchema, type AwsTechnicalFacts } from "./aws-technical-review.ts";

const text = z.string().trim().min(1).max(1600);
// Saved prose stays backwards compatible. New bounded bullets and assumptions
// must finish a thought instead of filling a field and stopping mid-word.
const completeSentence = text.regex(/[.!?][\u201d\u2019"')\]]*$/u, "Finish the thought with a complete sentence.");
function serviceSubjects(d: { graph: z.infer<typeof architectureGraphSchema>; services: {nodeId:string;role:string;description:string}[] }) {
  const labels = new Map(d.graph.nodes.map(node => [node.id, node.label]));
  return d.services.map(service => ({ ...service, label: labels.get(service.nodeId) || "" }));
}
const architectDesignObject = z.object({
  capabilityProposals: z.array(capabilityProposalSchema).max(10).nullable().optional(),
  costUsageConfirmations: costUsageConfirmationsSchema.optional(),
  costDecisions: costDecisionsSchema.optional(),
  region: z.string().trim().min(1).max(80).optional(),
  agent: agentBriefSchema.nullable().optional(),
  customServiceBindings: customServiceBindingsSchema.nullable().optional(),
  customServiceSnapshots: customServicesSchema.optional(),
  awsTopology: awsTopologySchema.optional(),
  awsDesignRequirements: awsDesignRequirementsSchema.optional(),
  awsTechnicalFacts: awsTechnicalFactsSchema.optional(),
  graph: architectureGraphSchema,
  summary: text,
  assumptions: z.array(text).max(8),
  services: z.array(z.object({
    nodeId: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
    role: z.string().trim().min(1).max(100),
    description: z.string().trim().min(1).max(4000),
    review: text,
  }).strict()).min(2).max(48),
}).strict();
function checkArchitectDesign(d:z.infer<typeof architectDesignObject>,ctx:z.RefinementCtx) {
  const ids = new Set(d.services.map(s => s.nodeId));
  if (d.awsTopology) {
    for (const message of awsTopologyIssues(d.awsTopology, d.graph, serviceSubjects(d)))
      ctx.addIssue({ code: "custom", path: ["awsTopology"], message });
  } else if (d.graph.nodes.length > 20 || d.graph.edges.length > 30) {
    ctx.addIssue({ code: "custom", path: ["graph"], message: "A larger AWS design requires structured topology." });
  }
  if (d.awsDesignRequirements) {
    try {
      const evidence = checkAwsDesignRequirements(d, d.awsDesignRequirements.items);
      if (!d.awsTopology || new Set(d.awsDesignRequirements.items.map(item=>item.key)).size !== d.awsDesignRequirements.items.length ||
          JSON.stringify(evidence) !== JSON.stringify(d.awsDesignRequirements))
        throw new Error("Invalid saved design requirement evidence.");
    } catch {
      ctx.addIssue({ code: "custom", path: ["awsDesignRequirements"], message: "AWS requirement evidence must match this saved design." });
    }
  }
  if(d.capabilityProposals?.some(p=>p.serviceIds.some(id=>!ids.has(id))))ctx.addIssue({code:"custom",message:"Capability proposals must reference services in this saved source design."});
  if (ids.size !== d.services.length || ids.size !== d.graph.nodes.length || d.graph.nodes.some(n => !ids.has(n.id)))
    ctx.addIssue({ code: "custom", message: "Every diagram node requires exactly one service description." });
  if (d.agent?.version === 2 && d.agent.workflowGraph.version === 2) {
    const serviceIds = new Set(d.graph.nodes.map(n => n.id));
    if (d.agent.workflowGraph.serviceConnections.some(c => c.serviceNodeId !== null && !serviceIds.has(c.serviceNodeId)))
      ctx.addIssue({ code: "custom", message: "Workflow service connections must reference services in this same cloud design revision." });
    if(d.agent.documentBindings?.some(b=>!d.graph.nodes.some(n=>n.id===b.hostingServiceId&&n.icon&&DOCUMENT_HOST_ICONS.includes(n.icon))))ctx.addIssue({code:"custom",message:"Document bindings must reference a supported compute hosting service in the same cloud design."});
  }
  const bindings = d.customServiceBindings || [];
  if (new Set(bindings.map(b=>b.nodeId)).size!==bindings.length || bindings.some(b=>!d.graph.nodes.some(n=>n.id===b.nodeId && n.icon===null)))
    ctx.addIssue({code:"custom",message:"Custom services require distinct external diagram nodes."});
  if (d.customServiceSnapshots && (bindings.some(b=>!d.customServiceSnapshots!.some(s=>s.id===b.serviceId)) || d.customServiceSnapshots.some(s=>!bindings.some(b=>b.serviceId===s.id))))
    ctx.addIssue({code:"custom",message:"Custom service snapshots must match their diagram bindings."});
  if (d.awsTechnicalFacts) {
    const valid = validTechnicalOrigins(d.awsTechnicalFacts, d.graph);
    if (valid.s3Origins.length !== d.awsTechnicalFacts.s3Origins.length || valid.vpcOrigins.length !== (d.awsTechnicalFacts.vpcOrigins?.length ?? 0))
      ctx.addIssue({code:"custom",path:["awsTechnicalFacts"],message:"Technical facts must reference distinct saved connections and known resources."});
  }
}

function validTechnicalOrigins(facts: Omit<AwsTechnicalFacts, "vpcOrigins"> & { vpcOrigins?: AwsTechnicalFacts["vpcOrigins"] | null }, graph: z.infer<typeof architectureGraphSchema>) {
  const nodes = new Set(graph.nodes.map(node => node.id));
  const origins = [...facts.s3Origins, ...(facts.vpcOrigins ?? [])];
  const applies = (origin: typeof origins[number]) => {
    const edge = graph.edges[origin.edgeIndex];
    return edge?.from === origin.from && edge.to === origin.to &&
      origins.filter(other => other.edgeIndex === origin.edgeIndex).length === 1;
  };
  return {
    s3Origins: facts.s3Origins.filter(origin => applies(origin) && [origin.encryptionKeyNode, origin.readGrant?.resourceNode, origin.readGrant?.sourceDistribution,
      origin.kmsGrant?.resourceNode, origin.kmsGrant?.sourceDistribution].every(id => !id || nodes.has(id))),
    vpcOrigins: (facts.vpcOrigins ?? []).filter(applies),
  };
}
export const architectDesignSchema = architectDesignObject.superRefine(checkArchitectDesign);
export type ArchitectDesign = z.infer<typeof architectDesignSchema>;
export class ArchitectureProviderError extends Error {
  constructor() {
    super("The agent returned services from a different cloud. Your previous diagram is unchanged.");
    this.name = "ArchitectureProviderError";
  }
}
export function validateArchitectProvider(design: ArchitectDesign, provider: "AWS" | "Azure") {
  if (design.awsTopology && (provider !== "AWS" || design.agent)) throw Error("Structured AWS topology applies only to AWS architecture designs.");
  if (design.awsTechnicalFacts && (provider !== "AWS" || design.agent)) throw Error("AWS technical facts apply only to AWS architecture designs.");
  if(provider!=="AWS"&&design.capabilityProposals?.length)throw Error("AWS enterprise capabilities cannot be proposed for an Azure design.");
  if (design.graph.nodes.some(n => n.icon && iconProvider(n.icon) !== (provider === "AWS" ? "aws" : "azure")))
    throw new ArchitectureProviderError();
}
export const architectResponseSchema = z.object({
  message: z.string().trim().min(1).max(6000),
  points: z.array(text).max(6),
  revisionTitle: z.string().trim().min(1).max(160),
  design: architectDesignSchema.nullable(),
  documentationChecks: z.array(z.object({
    claim: text, finding: text,
    status: z.enum(["supported", "uncertain", "conflict"]),
    sources: z.array(z.string().regex(/^https:\/\/[^\s]+$/)).max(6),
  }).strict()).max(6),
}).strict();
export type ArchitectResponse = z.infer<typeof architectResponseSchema>;
// Generate each node and its details together. A second model-authored service
// list allowed actor/details omissions; the controller now derives that list.
const generatedGraphSchema = diagramSchema.safeExtend({
  nodes: z.array(diagramSchema.shape.nodes.element.extend({
    details: architectDesignObject.shape.services.element.omit({nodeId:true}),
  })).min(2).max(20),
});
const generatedDesignObject = architectDesignObject.omit({services:true,customServiceSnapshots:true,costDecisions:true,costUsageConfirmations:true,awsTopology:true,awsDesignRequirements:true,awsTechnicalFacts:true}).extend({
  capabilityProposals: z.array(capabilityProposalSchema).max(10).nullable(),
  region:z.string().trim().min(1).max(80), assumptions:z.array(completeSentence).max(8), graph:generatedGraphSchema,
  // Zod's discriminatedUnion emits oneOf, which strict model output schemas
  // reject. The version constants keep these alternatives disjoint; a normal
  // union emits supported anyOf while retaining the same local validation.
  agent: z.union([agentBriefSchema.options[0],graphAgentBriefSchema.safeExtend({documentBindings:z.array(documentBindingSchema).min(1).max(4).nullable()})]).nullable(), customServiceBindings:customServiceBindingsSchema.nullable(),
});
const strictAwsTechnicalFacts = awsTechnicalFactsSchema.extend({ vpcOrigins: vpcOriginFactsSchema.nullable() });
const generatedAwsDesignObject = generatedDesignObject.extend({
  awsTopology: awsTopologySchema,
  awsTechnicalFacts: strictAwsTechnicalFacts.partial({ vpcOrigins: true }).nullable().optional(),
  graph: architectureGraphSchema.safeExtend({
    nodes: z.array(generatedGraphSchema.shape.nodes.element).min(2).max(48),
  }),
});
function canonicalGeneratedDesign(design:z.infer<typeof generatedDesignObject> | z.infer<typeof generatedAwsDesignObject>): ArchitectDesign {
  const {capabilityProposals,awsTechnicalFacts,...base}={awsTechnicalFacts:undefined,...design};
  const canonical = {...base,...(capabilityProposals?{capabilityProposals}:{}), graph:{...design.graph,nodes:design.graph.nodes.map(({details:_details,...node})=>node)},
    services:design.graph.nodes.map(node=>({nodeId:node.id,...node.details}))};
  if (!("awsTopology" in design)) return canonical;
  const protectedNodes = new Set([
    ...(capabilityProposals ?? []).flatMap(proposal => proposal.serviceIds),
    ...(design.customServiceBindings ?? []).map(binding => binding.nodeId),
    ...(design.awsTopology.presentation?.references ?? []).map(reference => reference.nodeId),
  ]);
  const folded = foldAwsScopeNodes(canonical.graph, design.awsTopology, protectedNodes);
  const diagram = folded ? { ...canonical, graph: folded.graph,
    services: canonical.services.filter(service => !folded.removed.has(service.nodeId)) } : canonical;
  const remap = <T extends { edgeIndex: number }>(origins: T[]) => folded
    ? origins.flatMap(origin => folded.indexes.has(origin.edgeIndex) ? [{ ...origin, edgeIndex: folded.indexes.get(origin.edgeIndex)! }] : [])
    : origins;
  const facts = awsTechnicalFacts && validTechnicalOrigins({ ...awsTechnicalFacts,
    s3Origins: remap(awsTechnicalFacts.s3Origins), vpcOrigins: remap(awsTechnicalFacts.vpcOrigins ?? []),
  }, diagram.graph);
  return { ...diagram, ...(facts && (facts.s3Origins.length || facts.vpcOrigins.length) ? {
    awsTechnicalFacts: { version: 1 as const, s3Origins: facts.s3Origins, ...(facts.vpcOrigins.length ? { vpcOrigins: facts.vpcOrigins } : {}) },
  } : {}),
    awsTopology: normalizeGeneratedAwsTopology(folded?.topology ?? design.awsTopology, diagram.graph, serviceSubjects(diagram)) };
}
// Keep the raw schema transform-free for strict JSON schema serialization.
export const architectGenerationResponseSchema = architectResponseSchema.omit({design:true}).extend({
  points:z.array(completeSentence).max(6),
  design:generatedDesignObject.superRefine((d,ctx)=>checkArchitectDesign(canonicalGeneratedDesign(d),ctx)).nullable(),
});
export const architectGenerationResponseValidator = architectGenerationResponseSchema.transform(output=>
  architectResponseSchema.parse({...output,design:output.design?canonicalGeneratedDesign(output.design):null}));
export const awsArchitectGenerationResponseSchema = architectGenerationResponseSchema.extend({
  design: generatedAwsDesignObject.extend({
    awsTopology: awsTopologySchema.extend({ presentation: awsPresentationSchema.nullable() }),
    awsTechnicalFacts: strictAwsTechnicalFacts.nullable(),
  }).nullable(),
});
export const awsArchitectGenerationResponseValidator = awsArchitectGenerationResponseSchema.extend({
  design: generatedAwsDesignObject.superRefine((d, ctx) => {
    const canonical = canonicalGeneratedDesign(d);
    checkArchitectDesign(canonical, ctx);
    if (canonical.awsTopology) {
      for (const message of generatedAwsPlacementIssues(canonical.awsTopology, serviceSubjects(canonical)))
        ctx.addIssue({ code: "custom", path: ["awsTopology"], message });
    }
  }).nullable(),
}).transform(output=>
  architectResponseSchema.parse({...output,design:output.design?canonicalGeneratedDesign(output.design):null}));
export type ArchitectureRun = {
  enterprise?: import("./enterprise.ts").EnterpriseContext;
  enterpriseFollowUp?: import("./enterprise-clarification.ts").EnterpriseFollowUp;
  securityFollowUp?: {reportId:string;findingId:string};
  securityPolicy?: import('./design-security.ts').SecurityPolicy;
  id: string; projectId: string; baseRevisionId: string; baseRevisionSha256: string;
  state: "running" | "completed" | "failed" | "cancelled";
  stage: string; createdAt: string; finishedAt?: string;
  model: ModelIdentity; output?: ArchitectResponse; error?: string;
  revisionId?: string; usage?: Usage | null; documentation?: DocumentationReview;
  preview?: { text: string; sequence: number };
  architecturalProfile?: ArchitecturalProfile | null;
  profileSelectionKey?: string;
  designRegion?: string;
};
export type ArchitectureStreamUpdate =
  | { type: "progress"; runId: string; projectId: string; stage: string; text: string; sequence: number }
  | { type: "result"; run: ArchitectureRun };
