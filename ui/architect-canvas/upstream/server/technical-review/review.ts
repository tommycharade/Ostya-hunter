import { reviewWorkloadIntegrations, workloadReviewVersion } from "./workload.ts";
import type { DesignSnapshot } from "../../shared/design-snapshot.ts";
import { resolveServiceIdentity } from "../../shared/service-identity.ts";
import type { AwsTechnicalFacts, TechnicalFinding, TechnicalReport, TechnicalReviewStatus } from "../../shared/aws-technical-review.ts";
import { catalogueDigest, sha256, technicalCatalogue, type TechnicalCatalogue } from "./catalogue.ts";
import { isAlbVpcOrigin, reviewAlbVpcOrigin } from "./vpc-origin.ts";

type Origin = AwsTechnicalFacts["s3Origins"][number];
const accessPatterns = {
  oac: /\b(?:OAC|origin access control)\b/i,
  oai: /\b(?:OAI|origin access identity)\b/i,
  public: /\b(?:public S3 origin|public bucket access)\b/i,
};
const endpointPatterns = {
  "bucket-rest": /\b(?:S3 (?:bucket )?REST|bucket REST endpoint|regular S3 bucket origin)\b/i,
  website: /\b(?:S3 (?:static )?)?website (?:hosting )?endpoint\b/i,
};
const encryptionPatterns = {
  "sse-s3": /\b(?:SSE-S3|S3-managed (?:keys|encryption))\b/i,
  "sse-kms": /\b(?:SSE-KMS|KMS-encrypted|encrypted with (?:AWS )?KMS)\b/i,
};
type Encryption = keyof typeof encryptionPatterns;

export function documentedS3Encryption(typed: Encryption | null | undefined, saved: string[]) {
  const relevant = saved.flatMap(text => text.split(/\n|(?<=[.!?])\s+|;\s*/))
    .filter(text => !text.trim().endsWith("?") &&
      !/\b(?:unless|if|may|might|could|option|alternative|for example|unconfirmed|unspecified|undecided|unknown|pending|assum\w*|to confirm|to decide|TBD)\b|\be\.g\./i.test(text))
    .flatMap(text => text.split(/\s+(?:and|but|while)\s+(?=(?:(?:it|the bucket|the origin)\s+)?(?:is|are|uses?|does|has|remains?)\b)/i));
  const included = new Set<Encryption>(typed ? [typed] : []);
  const excluded = new Set<Encryption>();
  const evidence = typed ? [`Saved origin fact: ${typed}`] : [];
  for (const clause of relevant) {
    const modes = (Object.keys(encryptionPatterns) as Encryption[]).filter(mode => encryptionPatterns[mode].test(clause));
    if (!modes.length) continue;
    const negative = /\b(?:not|never|no|without)\b/i.test(clause);
    // A complex negative may refer to another part of the statement.
    const explicitDenial = /\b(?:not|never|no|without)\s+(?:(?:use[sd]?|using|enable[sd]?|require[sd]?|have|encrypted with)\s+)?(?:SSE-[A-Z]+|S3-managed|KMS-encrypted)/i.test(clause) ||
      /\b(?:SSE-(?:S3|KMS)|S3-managed encryption)\s+(?:is|was|will be)\s+(?:not|never)\s+(?:used|enabled|configured)/i.test(clause);
    if (negative && !explicitDenial) continue;
    for (const mode of modes) (negative ? excluded : included).add(mode);
    evidence.push(clause.trim().slice(0, 500));
  }
  const conflict = included.size > 1 || [...included].some(mode => excluded.has(mode));
  return { value: !conflict && included.size === 1 ? [...included][0] : undefined, conflict, evidence };
}

function explicitFacts<T extends string>(typed: T | null | undefined, saved: string[], patterns: Record<T, RegExp>) {
  // Treat options, negations, open questions and example configurations as unresolved.
  const clauses = saved.flatMap(text => text.split(/\n|(?<=[.!?])\s+|;\s*/))
    .map(text => text.trim())
    .filter(text => !!text && !text.endsWith("?") &&
      !/\b(?:not|never|no|without|unless|if|may|might|could|option|alternative|for example|unconfirmed|unspecified|undecided|unknown|pending|assume|assumption|to confirm|to decide|TBD)\b|\be\.g\./i.test(text));
  const evidence = (Object.entries(patterns) as [T, RegExp][]).flatMap(([value, pattern]) =>
    clauses.filter(clause => pattern.test(clause)).slice(0, 1).map(text => ({ value, text: text.slice(0, 500) })),
  );
  const values = new Set([...evidence.map(item => item.value), ...(typed ? [typed] : [])]);
  return {
    value: values.size === 1 ? [...values][0] : undefined,
    conflict: values.size > 1,
    evidence: [...(typed ? [`Saved origin fact: ${typed}`] : []), ...evidence.map(item => item.text)],
  };
}

const sourceOf = ({ id, title, url, reviewedAt }: TechnicalCatalogue["source"]) => ({ id, title, url, reviewedAt });

export function evaluateAwsTechnicalReview(snapshot: DesignSnapshot, catalogue: TechnicalCatalogue = technicalCatalogue): TechnicalReport {
  const design = snapshot.revision.architecture.design;
  if (snapshot.provider !== "AWS" || snapshot.kind === "agent" || !design || design.agent)
    throw Error("Choose a saved AWS architecture design.");

  const { nodes, edges } = design.graph;
  const serviceDetails = new Map(design.services.map(service => [service.nodeId, service]));
  const identities = new Map(nodes.map(node => {
    const service = serviceDetails.get(node.id)!;
    return [node.id, resolveServiceIdentity({
      ...service, label: node.label, customService: design.customServiceBindings?.some(binding => binding.nodeId === node.id),
    }, "AWS")];
  }));
  const cloudfrontS3 = (from: string, to: string) => identities.get(from)?.serviceKey === "cloudfront" && identities.get(to)?.serviceKey === "s3";
  const origins = new Map(design.awsTechnicalFacts?.s3Origins.map(origin => [origin.edgeIndex, origin]));
  const vpcOrigins = new Map(design.awsTechnicalFacts?.vpcOrigins?.map(origin => [origin.edgeIndex, origin]));
  const nodeLabels = new Map(nodes.map(node => [node.id, node.label]));
  const customNodes = new Set(design.customServiceBindings?.map(binding => binding.nodeId));
  const enterprise = snapshot.revision.architecture.enterprise;
  let hasVpcPath = false;
  const findings: TechnicalFinding[] = [];
  const covered = new Set<string>();
  const source = sourceOf(catalogue.source);
  edges.forEach((edge, index) => {
    const { from, to, label } = edge;
    const reference = { from, to, edgeIndex: index };
    const facts = vpcOrigins.get(index);
    if (identities.get(from)?.serviceKey === "cloudfront" && isAlbVpcOrigin(edge,
      { ...serviceDetails.get(to)!, label: nodeLabels.get(to)!, customService: customNodes.has(to) }, facts)) {
      hasVpcPath = true;
      covered.add(from);
      covered.add(to);
      findings.push(...reviewAlbVpcOrigin(design, enterprise, edge, index, facts, catalogue.vpc));
      return;
    }
    if (!cloudfrontS3(from, to)) {
      findings.push({ ...reference, id: `edge:${index}:coverage`, status: "unchecked", title: "Connection coverage",
        detail: "The current AWS catalogue has no compatibility rule for this connection.", evidence: [] });
      return;
    }
    covered.add(from);
    covered.add(to);
    const add = (rule: keyof TechnicalCatalogue["ruleVersions"], title: string, status: TechnicalReviewStatus, detail: string, evidence: string[]) => {
      findings.push({ ...reference, id: `edge:${index}:${rule}`, rule: { id: `cloudfront-s3.${rule}`, version: catalogue.ruleVersions[rule], source },
        title, status, detail, evidence: [...new Set(evidence)] });
    };
    const origin = origins.get(index);
    const uniqueDistribution = edges.filter(e => e.to === to && cloudfrontS3(e.from, e.to)).length === 1;
    const saved = [label, ...(uniqueDistribution ? [serviceDetails.get(to)!.description] : [])];
    const access = explicitFacts(origin?.access, saved, accessPatterns);
    if (!access.value) {
      add("origin", "S3 origin access", "missing", access.conflict
        ? "Saved details disagree on how CloudFront accesses this S3 origin."
        : "Specify the access method for this origin, such as CloudFront Origin Access Control (OAC).", access.evidence);
      return;
    }
    if (access.value !== "oac") {
      add("origin", "S3 origin access", "unchecked", "This catalogue covers CloudFront Origin Access Control. The selected access method needs a separate review.", access.evidence);
      return;
    }

    const endpoint = explicitFacts(origin?.endpoint, saved, endpointPatterns);
    add("origin", "S3 endpoint compatibility", endpoint.value === "bucket-rest" ? "supported" : endpoint.value === "website" ? "incompatible" : "missing",
      endpoint.value === "bucket-rest" ? "The saved design uses an S3 bucket REST endpoint, which supports OAC."
        : endpoint.value === "website" ? "S3 website endpoints do not support OAC. Use the S3 bucket REST endpoint for this private origin."
          : endpoint.conflict ? "Saved details disagree on the S3 endpoint type." : "Specify whether CloudFront uses the bucket REST endpoint or an S3 website endpoint.",
      [...access.evidence, ...endpoint.evidence]);

    const grant = origin?.readGrant;
    const policyMatches = (policy: NonNullable<Origin["readGrant"]>, action: string, resource: string) =>
      policy.principal.toLowerCase() === "cloudfront.amazonaws.com" && policy.action.toLowerCase() === action &&
      policy.resourceNode === resource && policy.sourceDistribution === from;
    const grantEvidence = (policy: NonNullable<Origin["readGrant"]>) => [
      `Saved grant: ${policy.principal} · ${policy.action} · resource ${policy.resourceNode} · distribution ${policy.sourceDistribution ?? "unspecified"}`,
    ];
    const canRead = grant && policyMatches(grant, "s3:getobject", to);
    add("read", "Bucket read permission", canRead ? "supported" : grant?.sourceDistribution ? "incompatible" : "missing",
      canRead ? "The saved bucket grant allows CloudFront to read objects for this distribution."
        : "Document an s3:GetObject grant for cloudfront.amazonaws.com on this bucket, scoped to this distribution.",
      grant ? grantEvidence(grant) : []);

    const encryption = documentedS3Encryption(origin?.encryption, saved);
    if (!encryption.value) {
      add("encryption", "Origin encryption", "missing", encryption.conflict
        ? "Saved details disagree on the bucket encryption mode." : "Specify whether the origin uses SSE-S3 or SSE-KMS to determine whether a key policy is required.", encryption.evidence);
      return;
    }
    if (encryption.value === "sse-s3") {
      add("encryption", "Origin encryption", "supported", "The saved design uses SSE-S3 for this origin.", encryption.evidence);
      return;
    }
    const kms = origin?.kmsGrant, kmsKey = origin?.encryptionKeyNode;
    const keyRecognised = kmsKey && identities.get(kmsKey)?.serviceKey === "kms";
    const canDecrypt = keyRecognised && kms && policyMatches(kms, "kms:decrypt", kmsKey);
    if (keyRecognised) covered.add(kmsKey);
    add("kms", "KMS decrypt permission", canDecrypt ? "supported" : keyRecognised && kms?.sourceDistribution ? "incompatible" : "missing",
      canDecrypt ? "The saved key grant allows this CloudFront distribution to decrypt objects from the origin."
        : "Identify the bucket's KMS key and document a kms:Decrypt grant for this CloudFront distribution.",
      [...encryption.evidence, ...(kms ? grantEvidence(kms) : [])]);
  });
  const workloadFindings = reviewWorkloadIntegrations(design, nodeId => identities.get(nodeId)?.serviceKey, snapshot.region, enterprise);
  findings.push(...workloadFindings);
  for (const node of nodes) {
    const identity = identities.get(node.id)!;
    if (covered.has(node.id) || identity.classification === "actor" || identity.classification === "external") continue;
    findings.push({ id: `node:${node.id}:coverage`, from: node.id, status: "unchecked", title: "Service coverage",
      detail: "The current AWS catalogue has no applicable service rule for this component.", evidence: [] });
  }

  const inputSha256 = sha256(JSON.stringify({
    region: snapshot.region,
    nodes: nodes.map(({ id, label }) => ({ id, label })),
    edges,
    services: design.services.map(({ nodeId, role, description }) => ({ nodeId, role, description })),
    customServices: design.customServiceBindings,
    facts: design.awsTechnicalFacts,
    ...(workloadFindings.length ? { workloadReviewVersion, workloadFindings } : {}),
    ...(hasVpcPath ? { topology: design.awsTopology && {
      boundaries: design.awsTopology.boundaries,
      placements: design.awsTopology.placements.map(({ nodeId, boundaryId, spans }) => ({ nodeId, boundaryId, spans })),
    }, ownership: enterprise && { placements: enterprise.placements, accounts: enterprise.accounts.map(({ id, name, organisationId }) => ({ id, name, organisationId })) } } : {}),
  }));
  const catalogueSha256 = catalogueDigest(catalogue);
  const { projectId } = snapshot, { id: revisionId, number: revisionNumber } = snapshot.revision;
  return {
    id: sha256(JSON.stringify([projectId, revisionId, inputSha256, catalogueSha256])),
    projectId, revisionId, revisionNumber, region: snapshot.region,
    inputSha256, catalogueVersion: catalogue.version, catalogueSha256, findings,
  };
}
