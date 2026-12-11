import { z } from "zod";
import type { ArchitectDesign } from "./architecture.ts";
import type { AwsBoundary } from "./aws-topology.ts";

const keys = ["external-identity-center", "regional-alb-certificate", "office-hours-ecs-rds"] as const;
export type AwsRequirementKey = typeof keys[number];
type Key = AwsRequirementKey;
const savedEdge = z.object({ from: z.string(), to: z.string(), label: z.string() }).strict();
export const awsDesignRequirementsSchema = z.object({
  version: z.literal(1),
  items: z.array(z.object({
    key: z.enum(keys),
    quote: z.string().min(1).max(600),
    nodeIds: z.array(z.string()).min(1).max(48),
    edges: z.array(savedEdge).max(96),
  }).strict()).max(keys.length),
}).strict();
export type AwsDesignRequirements = z.infer<typeof awsDesignRequirementsSchema>;
type Requirement = Pick<AwsDesignRequirements["items"][number], "key" | "quote">;

const identity = /\b(?:IAM\s+)?Identity Center\b/i;
const certificate = /\b(?:ACM|Certificate Manager|certificates?)\b/i;
const alb = /\b(?:ALB|Application Load Balancer)\b/i;
const scheduler = /\b(?:EventBridge\s+)?Scheduler\b/i;
const officeHours = /\b(?:office|business|working)[ -]hours\b/i;
const ecs = /\b(?:ECS|Fargate)\b/i;
const rds = /\bRDS\b/i;
const outside = /\b(?:(?:outside|external to|separate from) (?:this |the |our )?workload (?:account|boundary)|external (?:service|dependency|identity))\b/i;
const start = /\b(?:start\w*|scale[- ]?up|restore (?:the )?desired count)\b/i;
const stop = /\b(?:stop\w*|scale[- ]?down|scale to zero)\b/i;
const retract = /^(?:(?:please|now)\s+)*(?:remove|drop|retire|disable|stop using|we no longer (?:need|require|want))\b/i;

const description: Record<Key, string> = {
  "external-identity-center": "Keep IAM Identity Center outside the workload account.",
  "regional-alb-certificate": "Save a distinct ACM certificate in the ALB’s Region and connect it to the ALB listener.",
  "office-hours-ecs-rds": "Document EventBridge Scheduler starting and stopping both ECS and RDS during office hours. Connect it to both targets or through a named automation service.",
};
const rules = {
  "external-identity-center": (clause: string) => identity.test(clause) && !/\b(?:not|never) outside\b/i.test(clause) &&
    (outside.test(clause) || /\bexternal (?:IAM )?Identity Center\b/i.test(clause)),
  "regional-alb-certificate": (clause: string) => certificate.test(clause) && alb.test(clause) && /\b(?:region(?:al)?|listener|TLS|HTTPS)\b/i.test(clause),
  "office-hours-ecs-rds": (clause: string) => officeHours.test(clause) && ecs.test(clause) && rds.test(clause) && start.test(clause) && stop.test(clause),
} satisfies Record<Key, (clause: string) => boolean>;

export function planAwsDesignRequirements(previous: AwsDesignRequirements | undefined, request: string) {
  const active = new Map<Key, Requirement>(previous?.items.map(({ key, quote }) => [key, { key, quote }]));
  const clauses = request.split(/\r?\n|(?<=[.;!?])\s+/).map(clause => clause.trim().replace(/^[\s*•-]+/, ""));
  for (const clause of clauses) {
    if (!clause || clause.endsWith("?")) continue;
    if (retract.test(clause)) {
      if (identity.test(clause)) active.delete("external-identity-center");
      if (certificate.test(clause) && alb.test(clause)) active.delete("regional-alb-certificate");
      if (officeHours.test(clause) && (scheduler.test(clause) || ecs.test(clause) || rds.test(clause))) active.delete("office-hours-ecs-rds");
      continue;
    }
    // A question, conditional suggestion or explicit prohibition is not a new commitment.
    if (/^(?:if|consider|we might|maybe|no|do not|don't|avoid|whether)\b/i.test(clause)) continue;
    for (const key of keys) if (rules[key](clause)) active.set(key, { key, quote: clause.slice(0, 600) });
  }
  return [...active.values()].map(item => ({ ...item, requirement: description[item.key] }));
}

export class AwsDesignRequirementError extends Error {
  readonly missing: Key[];
  constructor(missing: Key[]) {
    super(awsDesignRequirementMessage(missing));
    this.name = "AwsDesignRequirementError";
    this.missing = missing;
  }
}
export function awsDesignRequirementMessage(missing: readonly Key[]) {
  return "The updated design is missing required details. " + missing.map(key => description[key]).join(" ") +
    " Your previous revision is available.";
}

export function checkAwsDesignRequirements(design: ArchitectDesign, requirements: readonly Requirement[]): AwsDesignRequirements | undefined {
  if (!requirements.length) return undefined;
  const nodes = new Map(design.graph.nodes.map(node => [node.id, node]));
  const subjects = new Map(design.services.map(service => [service.nodeId, [nodes.get(service.nodeId)?.label, service.role].join(" ")]));
  const topology = design.awsTopology;
  const boundaries = new Map(topology?.boundaries.map(boundary => [boundary.id, boundary]));
  const locations = new Map(topology?.placements.map(placement => [placement.nodeId, placement.boundaryId]));
  const edges = design.graph.edges;
  const services = (pattern: RegExp) => [...subjects].filter(([, subject]) => pattern.test(subject)).map(([id]) => id);
  const within = (nodeId: string, kind: AwsBoundary["kind"]) => {
    let boundary = boundaries.get(locations.get(nodeId) || "");
    for (let depth = 0; boundary && depth < 8; depth++) {
      if (boundary.kind === kind) return boundary.id;
      boundary = boundaries.get(boundary.parentId || "");
    }
  };
  type Finding = Pick<AwsDesignRequirements["items"][number], "nodeIds" | "edges">;
  function evidence(key: Key): Finding | undefined {
    if (key === "external-identity-center") {
      const identities = services(identity);
      if (identities.length && identities.every(nodeId => within(nodeId, "external")))
        return { nodeIds: identities, edges: [] };
      return;
    }
    if (key === "regional-alb-certificate") {
      const loadBalancers = new Set(services(alb));
      const certificates = new Set(services(/\b(?:ACM|Certificate Manager)\b/i));
      const connections = edges.filter(edge => {
        const certificateNode = certificates.has(edge.from) ? edge.from : edge.to;
        const loadBalancer = certificateNode === edge.from ? edge.to : edge.from;
        const region = within(certificateNode, "region");
        return certificateNode !== loadBalancer && certificates.has(certificateNode) && loadBalancers.has(loadBalancer) && !!region &&
          region === within(loadBalancer, "region") && /\b(?:certificate|ACM|listener|TLS|HTTPS)\b/i.test(edge.label);
      });
      if (connections.length) return { nodeIds: [...new Set(connections.flatMap(edge => [edge.from, edge.to]))], edges: connections };
      return;
    }
    const schedules = services(scheduler).filter(nodeId => /\bEventBridge\b/i.test(subjects.get(nodeId) || ""));
    const databases = new Set(services(rds));
    const apps = new Set(services(ecs).filter(nodeId => !/\b(?:worker|scheduler)\s+task\b/i.test(subjects.get(nodeId) || "")));
    const automation = new Set(services(/\b(?:AWS Lambda|Step Functions|Systems Manager Automation)\b/i));
    for (const schedule of schedules) {
      const schedulerDetails = design.services.find(service => service.nodeId === schedule);
      const scheduled = edges.filter(edge => edge.from === schedule);
      const actions = [...scheduled, ...edges.filter(edge => scheduled.some(link => link.to === edge.from && automation.has(link.to)))]
        .filter(edge => !/\b(?:not|never|unconfirmed|unresolved|to confirm)\b/i.test(edge.label));
      const appEdges = actions.filter(edge => apps.has(edge.to) && (start.test(edge.label) || stop.test(edge.label)));
      const dbEdges = actions.filter(edge => databases.has(edge.to) && (start.test(edge.label) || stop.test(edge.label)));
      const recordsBoth = (items: typeof edges) => items.some(e => start.test(e.label)) && items.some(e => stop.test(e.label));
      if (!schedulerDetails || !officeHours.test(schedulerDetails.description) || !recordsBoth(appEdges) || !recordsBoth(dbEdges)) continue;
      const transports = scheduled.filter(edge => [...appEdges, ...dbEdges].some(action => action.from === edge.to));
      const evidence = [...transports, ...appEdges, ...dbEdges];
      return { nodeIds: [...new Set(evidence.flatMap(edge => [edge.from, edge.to]))], edges: evidence };
    }
  }
  const missing: Key[] = [];
  const items = requirements.flatMap(requirement => {
    const finding = evidence(requirement.key);
    if (!finding) {
      missing.push(requirement.key);
      return [];
    }
    return [{ key: requirement.key, quote: requirement.quote, ...finding }];
  });
  if (missing.length) throw new AwsDesignRequirementError(missing);
  return { version: 1, items };
}
