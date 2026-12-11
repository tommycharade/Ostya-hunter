import type { Project, Revision } from "./demo.ts";
import type { CustomService } from "../../shared/custom-services.ts";
import { reviewAwsTopology } from "../../shared/aws-topology.ts";

export const serviceIds = [
  "edge",
  "waf",
  "gateway",
  "appa",
  "appb",
  "redis",
  "primary",
  "standby",
] as const;
export type ServiceId = string;
export type ServiceContext = { serviceId: ServiceId; revisionId: string };
export type ServiceDetails = {
  id: ServiceId;
  name: string;
  instance: string;
  layer: string;
  icon: "edge" | "firewall" | "gateway" | "app" | "cache" | "database";
  description: string;
  connections: string;
  review: string;
  actions: string[];
  cloudIcon?: string | null;
  customService?: CustomService;
  location?: string;
  planned?: boolean;
  designNotes?: string[];
};

export function getServices(
  project: Project,
  revision: Revision,
): ServiceDetails[] {
  const design = revision.architecture.design;
  if (design) {
    const { enterprise } = revision.architecture;
    const savedTopology = design.awsTopology;
    const topology = savedTopology && enterprise ? reviewAwsTopology(savedTopology, enterprise).topology : savedTopology;
    const boundaries = new Map(topology?.boundaries.map(boundary => [boundary.id, boundary]));
    const placements = new Map(topology?.placements.map(placement => [placement.nodeId, placement]));
    const boundaryPath = (id: string) => {
      const path: string[] = [];
      let boundary = boundaries.get(id);
      while (boundary && path.length < 8) {
        path.unshift(boundary.label);
        boundary = boundary.parentId ? boundaries.get(boundary.parentId) : undefined;
      }
      return path.join(" › ");
    };
    return design.graph.nodes.map(node => {
      const detail = design.services.find(s => s.nodeId === node.id)!;
      const binding = design.customServiceBindings?.find(b=>b.nodeId===node.id);
      const customService = binding ? design.customServiceSnapshots?.find(s=>s.id===binding.serviceId) : undefined;
      const group = design.graph.groups.find(g => g.id === node.group);
      const placement = placements.get(node.id);
      const designNotes = placement?.notes.filter(note => !detail.description.includes(note) && !detail.review.includes(note));
      const location = placement?.spans.length
        ? placement.spans.map(boundaryPath).join(" / ")
        : placement && boundaryPath(placement.boundaryId);
      const label = (id: string) => design.graph.nodes.find(n => n.id === id)?.label || id;
      return {
        id: node.id, name: node.label, instance: detail.role,
        layer: group?.label || "Architecture", icon: "app", cloudIcon: node.icon,
        ...(customService ? {customService} : {}),
        ...(location ? { location, planned: placement?.status === "planned" } : {}),
        ...(designNotes?.length ? { designNotes } : {}),
        description: detail.description, review: detail.review,
        connections: design.graph.edges.filter(e => e.from === node.id || e.to === node.id).map(e => `${label(e.from)} → ${label(e.to)}${e.label ? ` (${e.label})` : ""}`).join("; ") || "No direct connections in this view.",
        actions: [`Review the resilience of ${node.label}`, `Suggest alternatives to ${node.label}`],
      };
    });
  }
  const aws = project.provider === "AWS";
  const { multiZone, cache, firewall } = revision.architecture;
  const edge = aws ? "Amazon CloudFront" : "Azure Front Door";
  const waf = aws ? "AWS WAF" : "Azure WAF";
  const gateway = aws ? "Application Load Balancer" : "Application Gateway";
  const app = aws ? "AWS Fargate" : "App Service";
  const database = aws ? "Amazon RDS" : "Azure Database for PostgreSQL";
  const redis = aws ? "Amazon ElastiCache" : "Azure Managed Redis";
  const availability = multiZone
    ? "Simplify to a single zone"
    : "Improve availability";
  const caching = cache ? "Remove the cache" : "Add a caching layer";
  const protection = firewall ? "Remove the firewall" : "Add edge protection";
  const services: ServiceDetails[] = [
    {
      id: "edge",
      name: edge,
      instance: "Public entry point",
      layer: "Edge",
      icon: "edge",
      description:
        "The first managed entry point for customer HTTPS traffic. It provides an edge delivery layer before requests reach the application network.",
      connections: `Customers → ${edge} → ${firewall ? waf : gateway}`,
      review:
        "Confirm TLS, routing and caching rules for the real workload. The diagram does not configure them.",
      actions: [protection],
    },
    {
      id: "gateway",
      name: gateway,
      instance: "Application routing",
      layer: "Network",
      icon: "gateway",
      description:
        "Routes incoming application requests to the compute layer. In the two-zone design, it connects to both application instances.",
      connections: `${firewall ? waf : edge} → ${gateway} → ${app}${multiZone ? " · Zones A & B" : " · Zone A"}`,
      review:
        "Define health checks, listeners and network access before implementation.",
      actions: [availability],
    },
  ];
  if (firewall)
    services.splice(1, 0, {
      id: "waf",
      name: waf,
      instance: "Web application firewall",
      layer: "Edge",
      icon: "firewall",
      description:
        "Represents application traffic filtering at the edge. Protection depends on the managed rules and policies configured during implementation.",
      connections: `${edge} → ${waf} → ${gateway}`,
      review:
        "Review managed rules, rate limits, monitoring and false positives before deployment.",
      actions: ["Remove the firewall"],
    });
  for (const id of (multiZone ? ["appa", "appb"] : ["appa"]) as ServiceId[]) {
    const zone = id === "appa" ? "A" : "B";
    services.push({
      id,
      name: app,
      instance: `Application · Zone ${zone}`,
      layer: "Compute",
      icon: "app",
      description: aws
        ? "Runs the application as managed containers without operating the underlying servers. This node represents the application capacity in the illustrated zone."
        : "Hosts the application on a managed platform. This node represents application capacity in the illustrated zone; the final plan and zone configuration still need validation.",
      connections: `${gateway} → ${app} (Zone ${zone}) → ${cache ? redis : `${database} primary`}`,
      review:
        "Choose capacity, scaling, health checks and secrets handling for the actual application.",
      actions: [availability, caching],
    });
  }
  if (cache)
    services.push({
      id: "redis",
      name: redis,
      instance: "Caching layer",
      layer: "Data",
      icon: "cache",
      description:
        "Provides an in-memory cache for frequently read data to reduce database reads. PostgreSQL remains the source of truth.",
      connections: `${app} → ${redis} → ${database} primary`,
      review:
        "Define expiry, invalidation and cache-miss behavior. The connector illustrates data flow, not a cache that automatically queries PostgreSQL.",
      actions: ["Remove the cache"],
    });
  for (const id of (multiZone
    ? ["primary", "standby"]
    : ["primary"]) as ServiceId[]) {
    const standby = id === "standby";
    services.push({
      id,
      name: database,
      instance: standby ? "PostgreSQL standby" : "PostgreSQL primary",
      layer: "Data",
      icon: "database",
      description: standby
        ? "Represents a second database copy for failover. It is a resilience component, rather than an additional application write endpoint."
        : "Stores the application's persistent relational data. The diagram places PostgreSQL in a private data layer, separate from the public entry point.",
      connections: standby
        ? `${database} primary → replication → standby`
        : `${cache ? redis : app} → PostgreSQL primary${multiZone ? " → standby replication" : ""}`,
      review:
        "Validate backups, recovery objectives, access controls and the provider's availability configuration.",
      actions: standby ? [availability] : [availability, caching],
    });
  }
  return services;
}
