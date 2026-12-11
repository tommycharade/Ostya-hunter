import type { ArchitectDesign } from "../../shared/architecture.ts";
import type { TechnicalFinding } from "../../shared/aws-technical-review.ts";
import type { EnterpriseContext } from "../../shared/enterprise.ts";
import { awsSharedReferences } from "../../shared/aws-topology-presentation.ts";

export const workloadReviewVersion = 1;

/** Review explicit proposed integration evidence. Missing operational inputs
 * are findings without implied implementation or approval. */
export function reviewWorkloadIntegrations(
  design: ArchitectDesign, serviceKey: (nodeId: string) => string | null | undefined,
  region: string, enterprise?: EnterpriseContext,
) {
  const findings: TechnicalFinding[] = [];
  const details = new Map(design.services.map(service => [service.nodeId, service.description]));
  const text = (nodeId: string) => details.get(nodeId) ?? "";
  const nodesFor = (key: string) => design.graph.nodes.filter(node => serviceKey(node.id) === key);
  const add = (id: string, from: string, status: "missing" | "incompatible", title: string, detail: string, evidence: string[] = [], to?: string) =>
    findings.push({ id: "workload:" + id, from, to, status, title, detail, evidence });

  const cognito = nodesFor("cognito");
  if (cognito.length === 1) {
    const issuer = cognito[0].id;
    const scopeIdentifiers = (description: string) => [...description.matchAll(
      /(?:^|[\s("`'])((?:https?:\/\/)?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+)(?=[\s")`',.;]|$)/g,
    )].map(match => match[1]);
    for (const api of nodesFor("api-gateway")) {
      const description = text(api.id);
      if (!/\bJWT authoriz(?:er|ation)\b/i.test(description) || !/\b(?:scopes?|AuthorizationScopes)\b/i.test(description)) continue;
      const configured = /^\s*(?:AuthorizationScopes|Required scopes?)\s*:\s*(.+)$/im.exec(description)?.[1];
      const qualified = scopeIdentifiers(configured ?? description);
      const declared = /^\s*(?:AuthorizationScopes|Required scopes?)\s*:\s*[`"']?([a-z][a-z0-9_-]*\.[a-z][a-z0-9._-]*)(?=[`"'\s,.;]|$)/im.exec(description)?.[1];
      const bare = declared ?? /(?:requires?|requiring|required scope(?:\s+is)?|scope(?:\s+must be)?\s*[:=])\s+(?:the\s+)?(?:scope\s+)?[`"']?([a-z][a-z0-9_-]*\.[a-z][a-z0-9._-]*)(?=[`"'\s,.;]|$)/i.exec(description)?.[1];
      if (!qualified.length && bare && !bare.startsWith("aws.cognito.")) {
        add(api.id + ":jwt-scope", api.id, "incompatible", "JWT route scope",
          "Use the full Cognito resource-server scope on this route and in the app client.", [bare], issuer);
      } else if (qualified.length && !qualified.some(scope => scopeIdentifiers(text(issuer)).includes(scope))) {
        add(api.id + ":jwt-scope", api.id, "missing", "JWT route scope",
          "Record the same resource-server scope in Cognito and on the HTTP API route.", qualified, issuer);
      }
    }
  }

  for (const origin of design.awsTechnicalFacts?.vpcOrigins ?? []) {
    const behaviour = text(origin.from);
    if (!/\bbasket\b|\/cart\b|\bmutations?\b/i.test(behaviour)) continue;
    const method = /\b(?:POST|PUT|PATCH)\b/.test(behaviour);
    const forwardsSession = /\bforward\w*\b[^.!]{0,160}\b(?:cookie|authorization|session|token)/i.test(behaviour);
    const personalisedCache = /\bCachingDisabled\b|\bno-store\b|\b(?:disabl\w*|bypass\w*)\b[^.!]{0,80}\bcach\w*|\b(?:uncached|caching disabled)\b/i.test(behaviour);
    if (!method || !forwardsSession || !personalisedCache) {
      add(origin.from + ":dynamic-origin", origin.from, "missing", "Dynamic storefront behaviour",
        "Record the write method, how the shopper session reaches the ALB and the cache policy for personalised responses.", [], origin.to);
    }
  }

  for (const node of design.graph.nodes) {
    const description = text(node.id);
    if (/\bMediaConvert\b/i.test(node.label) &&
        /\bendpoint discovery\b[^.!]{0,120}\b(?:required|prerequisites?)\b|\bmust discover\b[^.!]{0,40}\bendpoint\b/i.test(description) &&
        !/\b(?:no longer required|not required|optional)\b/i.test(description)) {
      add(node.id + ":endpoint", node.id, "incompatible", "MediaConvert endpoint",
        "Send CreateJob to the Regional endpoint directly. Endpoint discovery is optional.", [description.slice(0,500)]);
    }
  }

  for (const [index, edge] of design.graph.edges.entries()) {
    const label = edge.label;
    const input = serviceKey(edge.from), output = serviceKey(edge.to);
    const caller = design.graph.nodes.find(node => node.id === edge.from);
    if (input === "api-gateway" && output === "step-functions" && /\bDescribeExecution\b/i.test(label) &&
        /\bHTTP API\b/i.test(`${caller?.label ?? ""} ${text(edge.from)}`)) {
      add(edge.from + ":describe-execution", edge.from, "incompatible", "HTTP API execution status",
        "Amazon API Gateway HTTP API has no first-class DescribeExecution subtype. Use a Lambda proxy for the owner check and the Step Functions status request.",
        [label], edge.to);
    }
    if (input === "kinesis-data-streams" && /firehose/i.test(output ?? "") &&
        !/\bLATEST\b|\bnew(?:ly ingested)? (?:records|readings|events)\b/i.test(text(edge.to))) {
      add(edge.to + ":start-position", edge.to, "missing", "Firehose archive coverage",
        "The Kinesis source starts at LATEST. Identify forward coverage and any separately required backfill.", [label], edge.from);
    }
    if (input === "lambda" && output === "s3" && /\bpresign\w*\b/i.test(text(edge.from)) &&
        /\b(?:presign\w*|sign\w*|scope)\b.*\b(?:PUT|upload|URL)\b/i.test(label) &&
        !design.awsTopology?.presentation?.flows.some(flow => flow.edgeIndex === index && flow.role === "configuration")) {
      add(edge.from + ":upload-caller", edge.from, "incompatible", "Presigned upload caller",
        "Retain the resolver’s signing permission in its details and draw the upload from the client to S3.", [label], edge.to);
    }
  }

  if (!enterprise || !design.awsTopology?.presentation) return findings;
  const references = awsSharedReferences(design.graph, design.awsTopology, enterprise);
  for (const reference of references) {
    const dep = enterprise.dependencies.find(row => row.capabilityId === reference.capabilityId);
    if (!dep?.adopted || !dep.publication) continue;
    const hint = design.awsTopology.presentation.references.find(row => row.nodeId === reference.id);
    const endpoint = dep.publication.endpoints?.find(row => row.nodeId === hint?.providerServiceId);
    const from = reference.bound ? reference.id : design.graph.nodes[0].id;
    if (!endpoint) {
      add(dep.capabilityId + ":shared-endpoint", from, "missing", "Published capability integration",
        "Bind the workload integration to the exact service in the pinned publication.");
    } else if (/\bCloudWatch Logs\b/i.test(endpoint.label) && /\bdestination\b/i.test(endpoint.label) &&
        endpoint.region && endpoint.region !== region) {
      add(dep.capabilityId + ":log-region", from, "incompatible", "Log subscription Region",
        "The CloudWatch Logs log group and logical destination need to share an AWS Region.", [region, endpoint.region]);
    }
  }
  return findings;
}
