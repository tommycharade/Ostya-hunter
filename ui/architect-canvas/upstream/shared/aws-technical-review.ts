import { z } from "zod";

const nodeId = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const grant = z.object({
  principal: z.string().trim().min(1).max(100),
  action: z.string().trim().min(1).max(100),
  sourceDistribution: nodeId.nullable(),
  resourceNode: nodeId,
}).strict();

const port = z.number().int().min(1).max(65535);
const listener = z.object({ protocol: z.enum(["http", "https"]), port }).strict();
const domain = z.string().trim().min(1).max(253);
export const vpcOriginFactsSchema = z.array(z.object({
  edgeIndex: z.number().int().min(0).max(95),
  from: nodeId,
  to: nodeId,
  originProtocol: z.enum(["http", "https", "match-viewer"]).nullable(),
  originPort: port.nullable(),
  listener: listener.nullable(),
  internetGatewayAttached: z.boolean().nullable(),
  ipMode: z.enum(["ipv4", "dual-stack", "ipv6-only"]).nullable(),
  freeSubnetIpv4: z.boolean().nullable(),
  freeSubnetIpv6: z.boolean().nullable(),
  ingress: z.object({
    source: z.enum(["service-security-group", "ipv4-prefix-list", "dual-stack-prefix-lists", "blocked"]),
    port,
  }).strict().nullable(),
  certificate: z.object({
    validationHost: domain,
    certificateNames: z.array(domain).min(1).max(20),
    trusted: z.boolean().nullable(),
  }).strict().nullable(),
  ramShare: z.object({
    coversDistributionAccount: z.boolean().nullable(),
    endpointProvided: z.boolean().nullable(),
    invitation: z.enum(["accept", "not-required"]).nullable(),
  }).strict().nullable(),
}).strict()).max(32);
export type VpcOriginFacts = z.infer<typeof vpcOriginFactsSchema>[number];

export const awsTechnicalFactsSchema = z.object({
  version: z.literal(1),
  s3Origins: z.array(z.object({
    edgeIndex: z.number().int().min(0).max(95),
    from: nodeId,
    to: nodeId,
    access: z.enum(["oac", "oai", "public"]).nullable(),
    endpoint: z.enum(["bucket-rest", "website"]).nullable(),
    encryption: z.enum(["sse-s3", "sse-kms"]).nullable(),
    readGrant: grant.nullable(),
    encryptionKeyNode: nodeId.nullable(),
    kmsGrant: grant.nullable(),
  }).strict()).max(32),
  vpcOrigins: vpcOriginFactsSchema.optional(),
}).strict();
export type AwsTechnicalFacts = z.infer<typeof awsTechnicalFactsSchema>;

export const awsTechnicalGenerationGuidance = `Before returning an AWS architecture proposal, compare each CloudFront origin with the technical rules below. Resolve configuration choices you own as part of the design and record them explicitly. If a confirmed user requirement conflicts with AWS, ask one specific question instead of silently overriding it. Ask only for genuinely user-owned information, such as an existing hostname, account or network constraint. Do not ask the user to look up an engineering rule the architect already has.
For a private S3 origin, use OAC with the S3 bucket REST endpoint. Scope the bucket's s3:GetObject grant to cloudfront.amazonaws.com and that exact distribution. For SSE-KMS, scope the decrypt grant to the designated key and distribution. An S3 website endpoint cannot use OAC. Choose and document an encryption mode when the design owns that choice.
For a private ALB VPC origin, place the ALB in private subnets in a supported Region, include an internet gateway attached to its VPC, plan private address capacity, match the CloudFront protocol and port to the ALB listener, and scope ALB ingress to the supported CloudFront source. For HTTPS, design the hostname and trusted listener certificate together. Use a clear DNS input contract when the design owns that choice. If the distribution and ALB belong to different accounts, document an AWS RAM share scoped to that distribution account and the endpoint handoff.
For explicitly designed CloudFront origins, include awsTechnicalFacts version 1. Tie each s3Origins or vpcOrigins entry to the exact zero-based directed edge index and endpoint IDs. For an S3 origin, record access, endpoint and encryption. Record the intended bucket grant including the S3 bucket node and scoped CloudFront distribution node. For SSE-KMS, record the key node and scoped decrypt grant when designed.
For a CloudFront VPC origin targeting an application load balancer, label the exact edge as a VPC origin and record its origin protocol and port, the applicable ALB listener, and any explicit internet gateway attachment, origin address mode and subnet capacity plan. Record an ingress source and port only when the design specifies the actual ALB security group rule. For HTTPS, use the selected origin name or forwarded Host that CloudFront will validate and the names explicitly covered by the trusted listener certificate. If those names are deferred, set certificate to null and put the DNS input contract or open decision in prose. Do not substitute placeholder certificate names or mark unconfirmed trust as false. For cross-account paths, record whether the documented AWS RAM share covers the distribution's account, how it receives the endpoint, and whether it accepts an invitation or uses an established no-invitation flow. Do not invent account IDs, certificates, subnet availability or live implementation results. Use null for unknown decisions, and null or an empty list for unused vpcOrigins. Preserve relevant facts on revision changes and omit obsolete entries. Set awsTechnicalFacts to null when there are no applicable design decisions.`;

export const awsTechnicalReviewRoute = /^\/api\/projects\/([^/]+)\/aws-technical-review(?:\/(reports|sources)(?:\/([a-f0-9]{64}))?)?$/;
export const technicalReviewRevisionSchema = z.object({ revisionId: z.string().uuid() }).strict();
export const technicalReviewRefreshSchema = technicalReviewRevisionSchema.extend({
  reportId: z.string().regex(/^[a-f0-9]{64}$/),
  findingId: z.string().min(1).max(100),
}).strict();

export type TechnicalReviewStatus = "supported" | "incompatible" | "missing" | "unchecked";
export type TechnicalSourceState = "reviewed" | "changed" | "unavailable";
export type TechnicalSource = {
  id: string;
  title: string;
  url: string;
  reviewedAt: string;
};
export type TechnicalFinding = {
  id: string;
  rule?: { id: string; version: number; source: TechnicalSource };
  status: TechnicalReviewStatus;
  title: string;
  detail: string;
  evidence: string[];
  from: string;
  to?: string;
  edgeIndex?: number;
};
export type TechnicalReport = {
  id: string;
  projectId: string;
  revisionId: string;
  revisionNumber: number;
  region: string;
  inputSha256: string;
  catalogueVersion: string;
  catalogueSha256: string;
  findings: TechnicalFinding[];
};
export type TechnicalSourceStatus = {
  id: string;
  state: TechnicalSourceState;
  checkedAt?: string;
  lastSuccessAt?: string;
  observedSha256?: string;
};
export type TechnicalReportEntry = Pick<TechnicalReport, "id" | "revisionId" | "catalogueVersion"> & { createdAt: string };
export type TechnicalReviewView = {
  report: TechnicalReport;
  reports: TechnicalReportEntry[];
  sources: TechnicalSourceStatus[];
  currentCatalogueSha256: string;
};
