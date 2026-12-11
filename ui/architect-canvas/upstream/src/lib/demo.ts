import { layoutEdgeId, sampleLayoutIdentity } from "../../shared/diagram-layout-identity.ts";
import { getServices } from "./service-details.ts";
import type { ServiceContext } from "./service-details.ts";
import type { ArchitectDesign } from "../../shared/architecture.ts";
import { compileCanvas } from "./graph-canvas.ts";
import type { ArchitecturalProfile } from "../../shared/architectural-profiles.ts";
import { randomAwsStarter } from "../../shared/aws-starters.ts";
import { randomAzureStarter } from "../../shared/azure-starters.ts";
import type { AccountMapIdentity, AccountMapRevision } from "../../shared/account-maps.ts";

export type Provider = "AWS" | "Azure";
export type Architecture = {
  enterprise?: import("../../shared/enterprise.ts").EnterpriseContext;
  securityPolicy?: import('../../shared/design-security.ts').SecurityPolicy;
  multiZone: boolean;
  cache: boolean;
  firewall: boolean;
  design?: ArchitectDesign;
  region?: string;
  profile?: ArchitecturalProfile | null;
};
export type Revision = {
  id: string;
  number: number;
  title: string;
  createdAt: string;
  architecture: Architecture;
  accountMap?: AccountMapRevision;
};
export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  points?: string[];
  revision?: number;
  agent?: { runId: string; model: string; profile?: ArchitecturalProfile | null; securityFollowUp?: {reportId:string;findingId:string} };
  serviceContext?: ServiceContext;
  enterpriseClarification?: import("../../shared/enterprise-clarification.ts").EnterpriseClarification;
};
export type Project = {
  accountMap?: AccountMapIdentity;
  accountSecurityBaselineId?: string | null;
  securityScope?: import('../../shared/design-security.ts').SecurityScope;
  folderId?: string | null;
  costAssumptions?: Record<string, import("../../shared/cost-estimate.ts").CostAssumptions>;
  id: string;
  name: string;
  description: string;
  provider: Provider;
  kind?: "architecture" | "agent";
  region: string;
  messages: ChatMessage[];
  revisions: Revision[];
  architecturalProfileId?: string | null;
};
export type Profile = {
  name: string;
  email: string;
  compact: boolean;
  notifications: boolean;
};

export const uid = () => crypto.randomUUID();
const stamp = () => new Date().toISOString();
export const defaultProfile: Profile = {
  name: "Tom Mooney",
  email: "tom@example.com",
  compact: false,
  notifications: true,
};
export const latest = (project: Project) => project.revisions.at(-1)!;
export const regionFor = (project: Project, revision = latest(project)) => revision.architecture.region || project.region;

export function createProject(
  name: string,
  provider: Provider,
  description = "",
  seeded = false,
  kind: "architecture" | "agent" = "architecture",
): Project {
  const architecture: Architecture = {
    multiZone: seeded,
    cache: false,
    firewall: false,
  };
  return {
    id: uid(),
    name,
    description,
    provider,
    ...(kind === "agent" ? { kind } : {}),
    region: provider === "AWS" ? "eu-west-2" : "UK South",
    messages: seeded
      ? [
          {
            id: uid(),
            role: "user",
            text:
              provider === "AWS"
                ? "Help me design a resilient e-commerce platform on AWS. We need to handle variable traffic, keep customer data private, and have room to grow."
                : "Design an Azure platform for our customer data. Keep the application highly available and the database on a private network.",
          },
          {
            id: uid(),
            role: "assistant",
            text: `Here’s a starting architecture for your ${provider === "AWS" ? "commerce platform" : "customer data platform"}. I’ve separated the public entry point from your application and data layers.`,
            points: [
              provider === "AWS"
                ? "ECS Fargate services across two availability zones to handle changing demand."
                : "App Service instances across two zones for application resilience.",
              provider === "AWS"
                ? "A private RDS PostgreSQL database with a standby in a second zone."
                : "Azure Database for PostgreSQL with a zone-redundant standby.",
              "A single, managed entry point for routing traffic to your services.",
            ],
            revision: 1,
          },
          {
            id: uid(),
            role: "assistant",
            text: "A good next step is a caching layer to reduce database reads. Would you like to explore that, add edge protection, or simplify this design?",
          },
        ]
      : [
          {
            id: uid(),
            role: "assistant",
            text: kind === "agent"
              ? `Let’s design your agent on ${provider}. What should it do, who will use it, and which data or tools will it need? We’ll design its behaviour and cloud architecture, generate its application code, evaluate it, then export it for deployment in your own ${provider} account. Actions requiring human approval will be explicit in the design.`
              : `Your ${provider} project is ready with a sample starting diagram. Describe what you want to build, your users and any constraints. I can create a design around your requirements and refine it with you.`,
            ...(kind === "agent" ? {} : { revision: 1 }),
          },
        ],
    revisions: [
      {
        id: uid(),
        number: 1,
        title: kind === "agent" ? "Agent project created" : "Initial architecture",
        createdAt: stamp(),
        architecture,
      },
    ],
  };
}

export function seedProjects(): Project[] {
  return [
    createProject(
      "Commerce platform",
      "AWS",
      "A resilient foundation for modern commerce.",
      true,
    ),
    createProject(
      "Customer data hub",
      "Azure",
      "A private, available customer data platform.",
      true,
    ),
    createWorkspaceProject(
      "Developer portal",
      "AWS",
      "Internal tools, built to grow with the team.",
    ),
  ];
}

// New user workspaces share this factory in local and hosted modes. The fixed
// createProject examples remain available for the guided demo and old fixtures.
export function createWorkspaceProject(
  name: string,
  provider: Provider,
  description = "",
  kind: "architecture" | "agent" = "architecture",
): Project {
  const project = createProject(name, provider, description, false, kind);
  if (kind !== "architecture") return project;
  const design = provider === "AWS" ? randomAwsStarter() : randomAzureStarter();
  latest(project).architecture.design = design;
  latest(project).title = `Starting example: ${design.graph.title}`;
  project.messages[0].text = `Your ${provider} project starts with an example: ${design.graph.title}. ${design.summary} Describe what you want to build, your users and any constraints, and I can adapt or replace this starting point around your requirements.`;
  return project;
}

export type DemoReply = {
  text: string;
  points?: string[];
  architecture?: Architecture;
  title?: string;
};

// Deliberately bounded demo actions. Arbitrary prompts are never presented as live AI output.
export function answerDemo(
  project: Project,
  prompt: string,
  context?: ServiceContext,
): DemoReply {
  if (context) {
    const revision = project.revisions.find((r) => r.id === context.revisionId);
    const service =
      revision &&
      getServices(project, revision).find((s) => s.id === context.serviceId);
    if (!service || !revision)
      return {
        text: "That service is no longer in this revision. Select a service in the current diagram to continue.",
      };
    if (/\b(explain|describe|what|why|how|tell|role)\b/i.test(prompt))
      return {
        text: `${service.name} · ${service.instance}, architecture v${revision.number}. ${service.description}`,
        points: [
          service.connections,
          service.review,
          "This is a guided explanation of the illustrated design; no cloud configuration has been inspected.",
        ],
      };
    if (revision.id !== latest(project).id)
      return {
        text: "You’re viewing an earlier revision. Return to the latest architecture before requesting a change.",
      };
    // Only the explicit, scoped demo actions below may alter the design.
    const aliases: Record<string, RegExp> = {
      "Remove the cache":
        /\b(remove|disable)\b.*\b(cache|redis|elasticache)\b/i,
      "Add a caching layer":
        /\b(add|enable)\b.*\b(cache|caching|redis|elasticache)\b/i,
      "Remove the firewall":
        /\b(remove|disable)\b.*\b(firewall|waf|protection)\b/i,
      "Add edge protection": /\b(add|enable)\b.*\b(firewall|waf|protection)\b/i,
      "Simplify to a single zone":
        /\b(simplify|remove|disable)\b.*\b(zone|zones|standby|availability|redundancy)\b/i,
      "Improve availability":
        /\b(improve|enable|add)\b.*\b(availability|zones|resilience|standby|redundancy)\b/i,
    };
    const action =
      !/\b(don’t|don't|not|never)\b/i.test(prompt) &&
      service.actions.find(
        (a) =>
          a.toLowerCase() === prompt.trim().toLowerCase() ||
          aliases[a]?.test(prompt),
      );
    if (action) return answerDemo(project, action);
    return {
      text: `I can help explore changes to ${service.name} in this guided demo. Custom service configuration isn’t simulated yet. Choose a supported change below; your design has not changed.`,
      points: service.actions,
    };
  }
  const input = prompt.toLowerCase();
  const current = latest(project).architecture;
  const next = { ...current };
  const removing = /\b(remove|disable|without|simplify)\b/.test(input);
  const cache =
    project.provider === "AWS"
      ? "ElastiCache for Redis"
      : "Azure Managed Redis";
  if (/\b(cache|caching|redis)\b/.test(input)) {
    if (current.cache === !removing)
      return {
        text: removing
          ? "The design already has no cache. You can add caching, enable multi-zone availability, or add a web application firewall."
          : `The design already includes ${cache}. Try removing the cache or adding a web application firewall.`,
      };
    next.cache = !removing;
    return {
      architecture: next,
      title: removing ? "Removed the caching layer" : "Added a caching layer",
      text: removing
        ? "I’ve removed the caching layer from the diagram. Application reads now go directly to PostgreSQL."
        : `I’ve added ${cache} between your application and data layer. The updated design is on the canvas.`,
      points: removing
        ? [
            "Fewer services to operate.",
            "The database will handle the full read workload.",
          ]
        : [
            "Cache frequently read data to reduce database load.",
            "Keep PostgreSQL as the source of truth.",
            "Define cache expiry and invalidation before implementation.",
          ],
    };
  }
  if (/\b(waf|firewall|protection|protect|security)\b/.test(input)) {
    if (current.firewall === !removing)
      return {
        text: removing
          ? "There is no web application firewall in this revision."
          : "Edge protection is already included in this design. You can remove the firewall or explore a caching layer.",
      };
    next.firewall = !removing;
    return {
      architecture: next,
      title: removing ? "Removed edge protection" : "Added edge protection",
      text: removing
        ? "I’ve removed the web application firewall from the diagram."
        : `I’ve added ${project.provider === "AWS" ? "AWS WAF at the CloudFront edge" : "Azure WAF at Front Door"} to filter incoming application traffic.`,
      points: [
        "This is a design change only; no cloud resources have been deployed.",
        "Review managed rules, rate limits, and monitoring before deployment.",
      ],
    };
  }
  if (
    /\b(zone|zones|availability|resilien\w*|redundan\w*|simplify)\b/.test(input)
  ) {
    if (current.multiZone === !removing)
      return {
        text: removing
          ? "This is already a single-zone design."
          : "This design already spans two zones, with a primary database and a standby. Try adding a caching layer or edge protection next.",
      };
    next.multiZone = !removing;
    return {
      architecture: next,
      title: removing
        ? "Simplified to a single zone"
        : "Enabled multi-zone availability",
      text: removing
        ? "I’ve simplified the design to one application zone and one database. This reduces the number of services, but also reduces resilience to a zone failure."
        : "I’ve spread the application across two zones and added a database standby for failover.",
      points: [
        "The diagram is illustrative; availability depends on the final configuration.",
        "Test failover and recovery as part of implementation.",
      ],
    };
  }
  if (/\b(cost|costs|price|pricing|budget|estimate)\b/.test(input))
    return {
      text: "A useful cost estimate needs your workload assumptions. This demo doesn’t query cloud pricing or calculate a quote.",
      points: [
        "Expected requests per month and peak concurrency.",
        "Application CPU and memory, plus database size.",
        "Data transfer, region, backups, and availability requirements.",
      ],
    };
  return {
    text: "This is a guided UI demo, so I can demonstrate specific architecture changes rather than answer open-ended questions. Choose one of these actions or describe it in your own words.",
    points: [
      "Add or remove a caching layer.",
      "Add or remove a web application firewall.",
      "Enable multi-zone availability or simplify to a single zone.",
    ],
  };
}

export function applyReply(project: Project, reply: DemoReply): Project {
  const revision = reply.architecture
    ? {
        id: uid(),
        number: latest(project).number + 1,
        title: reply.title!,
        createdAt: stamp(),
        architecture: reply.architecture,
      }
    : undefined;
  return {
    ...project,
    messages: [
      ...project.messages,
      {
        id: uid(),
        role: "assistant",
        text: reply.text,
        points: reply.points,
        revision: revision?.number,
      },
    ],
    revisions: revision ? [...project.revisions, revision] : project.revisions,
  };
}

export type ServiceIcons = Record<
  "edge" | "gateway" | "app" | "database" | "cache" | "firewall",
  string
> & { resolve?: (key: string) => string | undefined };

export function diagramSource(
  project: Project,
  architecture: Architecture,
  icons: ServiceIcons,
  orientation?: "LR" | "TB",
  editable = false,
): string {
  if (architecture.design) return compileCanvas(architecture.design, key => icons.resolve?.(key), orientation ?? architecture.design.graph.direction,architecture.enterprise,editable);
  orientation ??= "LR";
  const aws = project.provider === "AWS";
  const { multiZone, cache, firewall } = architecture;
  const identity=editable ? sampleLayoutIdentity(project.provider,architecture) : undefined;
  const arrow=(name:string, from:string, to:string, kind="-->", label="") =>
    `${from} ${identity ? layoutEdgeId("sample:"+name)+"@" : ""}${kind}${label?`|${label}|`:""} ${to}`;
  const node = (id: string, icon: string, label: string) =>
    `${id}@{ img: "${icon}", label: "${label}", pos: "b", h: 52, constraint: "on" }`;
  return `${identity ? "%% ostya-layout "+JSON.stringify(identity)+"\n" : ""}flowchart ${orientation}
    visitors(["Customers & clients"])
    subgraph cloud["${aws ? "Amazon Web Services" : "Microsoft Azure"} · ${project.region}"]
      direction ${orientation}
      ${node("edge", icons.edge, aws ? "Amazon CloudFront" : "Azure Front Door")}
      ${firewall ? node("waf", icons.firewall, aws ? "AWS WAF" : "Azure WAF") + "\n"+arrow("edge_waf","edge","waf") : ""}
      subgraph network["${aws ? "Virtual private cloud" : "Virtual network"}"]
        direction ${orientation}
        ${node("gateway", icons.gateway, aws ? "Application Load Balancer" : "Application Gateway")}
        subgraph apps["Application tier"]
          direction ${orientation === "LR" ? "TB" : "LR"}
          ${node("appa", icons.app, `${aws ? "AWS Fargate" : "App Service"}<br/>Zone A`)}
          ${multiZone ? node("appb", icons.app, `${aws ? "AWS Fargate" : "App Service"}<br/>Zone B`) + "\nappa ~~~ appb" : ""}
        end
        ${cache ? node("redis", icons.cache, aws ? "Amazon ElastiCache" : "Azure Managed Redis") : ""}
        subgraph data["Private data layer"]
          direction ${orientation === "LR" ? "TB" : "LR"}
          ${node("primary", icons.database, `${aws ? "Amazon RDS" : "Azure Database"}<br/>PostgreSQL primary`)}
          ${multiZone ? node("standby", icons.database, `${aws ? "Amazon RDS" : "Azure Database"}<br/>PostgreSQL standby`) + "\n"+arrow("replication","primary","standby","-.->","Replication") : ""}
        end
        ${arrow("app_ingress","gateway","apps")}
        ${cache ? arrow("app_cache","apps","redis")+"\n"+arrow("cache_data","redis","data") : arrow("app_data","apps","data")}
      end
      ${arrow("gateway_ingress",firewall?"waf":"edge","gateway")}
    end
    ${arrow("viewer_https","visitors","edge","-->","HTTPS")}
    classDef client fill:#f1f3f8,stroke:#d3d9e3,color:#4a556a,rx:24
    class visitors client
    classDef service fill:#ffffff,stroke:transparent,color:#283246
    class edge,gateway,appa,primary${multiZone ? ",appb,standby" : ""}${cache ? ",redis" : ""}${firewall ? ",waf" : ""} service
    style cloud fill:#ffffff,stroke:#cbd2df,stroke-width:1px,stroke-dasharray:5 5,color:#475569
    style network fill:#f8f9fd,stroke:#d9dfea,color:#475569
    style apps fill:#ffffff,stroke:#e0e4ec,color:#475569
    style data fill:#ffffff,stroke:#e0e4ec,color:#475569
  `;
}
