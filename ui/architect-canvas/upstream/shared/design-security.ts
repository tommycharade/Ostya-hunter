import { currentSecurityCatalogue } from './security-catalogues.ts';
import type {AwsCoverageSnapshot} from './aws-fsbp-services.ts';
import { z } from "zod";
import { architecturalProfileSchema } from "./architectural-profiles.ts";
import type { ArchitecturalProfile } from "./architectural-profiles.ts";
import { securityStatusLabel, securityMarkdownValue, uniqueSecurityEvidence, securityFindingGuidance } from './security-reporting.ts';
const text = z.string().trim().max(4000),
  short = z.string().trim().max(160),
  id = z.string().uuid();
export const securityScopeSchema = z
  .object({ organisation: short, account: short, environment: short })
  .strict();
export type SecurityScope = z.infer<typeof securityScopeSchema>;
export const emptySecurityScope = (): SecurityScope => ({
  organisation: "",
  account: "",
  environment: "",
});
export const securityRequirementSchema = z
  .object({
    id,
    title: short.min(1),
    category: short.min(1),
    text: text.min(1),
    scope: z.enum(["organisation", "account", "environment", "workload"]),
    scopeName: short,
    responsibility: z.enum([
      "Platform/security team",
      "Workload team",
      "External party",
      "Unresolved",
    ]),
    owner: short,
    behaviour: text,
    provision: z.enum([
      "Centrally provided declaration",
      "Workload responsibility",
      "Planned",
      "Unknown",
    ]),
    obligations: text,
    references: z
      .array(
        z
          .string()
          .url()
          .refine((v) => /^https?:\/\//.test(v)),
      )
      .max(8),
    controlIds: z.array(short.min(1)).max(12),
    updatedBy: short,
    reviewDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict();
const accountBaselineObject = z
  .object({
    id,
    name: short.min(1),
    description: text,
    provider: z.enum(["AWS", "Azure"]),
    scope: z.enum(["organisation", "account", "environment"]),
    scopeName: short,
    version: z.number().int().positive(),
    archived: z.boolean(),
    updatedAt: z.iso.datetime(),
    updatedBy: short,
    requirements: z.array(securityRequirementSchema).max(24),
  })
  .strict();
export const accountBaselineSchema = accountBaselineObject.superRefine(
  (b, ctx) => {
    b.requirements.forEach((r, index) => {
      if (r.controlIds.some((id) =>
          currentSecurityCatalogue(b.provider === 'Azure' ? 'AWS' : 'Azure').controls.some(
            (c) => c.id.toLowerCase() === id.toLowerCase(),
          ),
        ))
      ctx.addIssue({
        code: "custom",
        path: ["requirements", index, "controlIds"],
        message:
          `Remove ${b.provider === 'Azure' ? 'AWS' : 'Azure'} control references from this ${b.provider} baseline. Choose references for the selected cloud.`,
      });
    });
  },
);
export type AccountBaseline = z.infer<typeof accountBaselineSchema>;
export const accountSecuritySettingsSchema = z
  .object({
    baselines: z.array(accountBaselineSchema).max(240),
    defaults: z.object({ AWS: id.nullable(), Azure: id.nullable() }).strict(),
  })
  .strict()
  .superRefine((s, c) => {
    const keys = s.baselines.map((b) => b.id + ":" + b.version);
    if (new Set(keys).size !== keys.length)
      c.addIssue({
        code: "custom",
        message: "Baseline versions must be unique.",
      });
    for (const b of s.baselines) {
      if (
        new Set(b.requirements.map((r) => r.id)).size !== b.requirements.length
      )
        c.addIssue({
          code: "custom",
          message: "Requirement IDs must be unique.",
        });
    }
    for (const p of ["AWS", "Azure"] as const)
      if (
        s.defaults[p] &&
        !currentBaselines(s).some(
          (b) => b.id === s.defaults[p] && b.provider === p && !b.archived,
        )
      )
        c.addIssue({
          code: "custom",
          message: "Select an active baseline for this cloud.",
        });
  });
export type AccountSecuritySettings = {
  baselines: AccountBaseline[];
  defaults: { AWS: string | null; Azure: string | null };
};
export const emptyAccountSecurity = (): AccountSecuritySettings => ({
  baselines: [],
  defaults: { AWS: null, Azure: null },
});
export function currentBaselines(s: AccountSecuritySettings) {
  const m = new Map<string, AccountBaseline>();
  for (const b of s.baselines)
    if (!m.has(b.id) || m.get(b.id)!.version < b.version) m.set(b.id, b);
  return [...m.values()];
}
export function resolveAccountBaseline(
  s: AccountSecuritySettings,
  p: { provider: "AWS" | "Azure"; accountSecurityBaselineId?: string | null },
) {
  const id =
    p.accountSecurityBaselineId === undefined ||
    p.accountSecurityBaselineId === "default"
      ? s.defaults[p.provider]
      : p.accountSecurityBaselineId;
  return (
    currentBaselines(s).find(
      (b) => b.id === id && b.provider === p.provider && !b.archived,
    ) || null
  );
}
export const baselineSelectionKey = (p: {
  accountSecurityBaselineId?: string | null;
}) =>
  p.accountSecurityBaselineId === undefined
    ? "default"
    : p.accountSecurityBaselineId === null
      ? "none"
      : p.accountSecurityBaselineId;
export const securityPolicySchema = z
  .object({
    version: z.literal(1),
    catalogueVersion: z.string().max(80).optional(),
    catalogueSha256: z.string().length(64).optional(),
    selectionKey: z.string().max(40),
    baseline: accountBaselineSchema.nullable(),
    scope: securityScopeSchema,
    profile: architecturalProfileSchema.nullable(),
  })
  .strict();
export type SecurityPolicy = {
  version: 1;
  catalogueVersion?: string;
  catalogueSha256?: string;
  selectionKey: string;
  baseline: AccountBaseline | null;
  scope: SecurityScope;
  profile: ArchitecturalProfile | null;
};
export function freezeSecurityPolicy(
  settings: AccountSecuritySettings,
  p: {
    provider: "AWS" | "Azure";
    accountSecurityBaselineId?: string | null;
    securityScope?: SecurityScope;
  },
  profile: ArchitecturalProfile | null,
): SecurityPolicy {
  return structuredClone({
    version: 1,
    catalogueSha256: currentSecurityCatalogue(p.provider).sha256,
    catalogueVersion: currentSecurityCatalogue(p.provider).version,
    selectionKey: baselineSelectionKey(p),
    baseline: resolveAccountBaseline(settings, p),
    scope: p.securityScope || emptySecurityScope(),
    profile,
  });
}
/** Versions are append-only, including archive records; old snapshots cannot be edited or removed. */
export function validateBaselineHistory(
  before: AccountSecuritySettings,
  after: AccountSecuritySettings,
) {
  accountSecuritySettingsSchema.parse(after);
  for (const b of before.baselines)
    if (
      JSON.stringify(
        after.baselines.find((n) => n.id === b.id && n.version === b.version),
      ) !== JSON.stringify(b)
    )
      throw Error("Saved baseline versions are immutable. Save a new version.");
  for (const b of after.baselines.filter(
    (n) =>
      !before.baselines.some((o) => o.id === n.id && o.version === n.version),
  )) {
    const previous = after.baselines.find(
      (o) => o.id === b.id && o.version === b.version - 1,
    );
    if (b.version !== 1 && !previous)
      throw Error("Baseline versions must be consecutive.");
    if (previous && previous.provider !== b.provider)
      throw Error("Copy the baseline to change its cloud provider.");
  }
}
export const connectionTopics = [
  "identity",
  "authentication",
  "permissions",
  "data",
  "transport",
  "trust",
  "operations",
] as const;
export const factSchema = z
  .object({
    requirementVersion: short.optional(),
    sourceRevisionId: id.optional(),
    designSha256: z.string().length(64).optional(),
    id,
    key: short.min(1),
    subject: short.min(1),
    value: text.min(1),
    state: z.enum(["Documented", "Unknown", "Not applicable"]),
    rationale: text.min(1),
    actor: short.min(1),
    at: z.iso.datetime(),
  })
  .strict();
export const exceptionSchema = z
  .object({
    id,
    findingId: short.min(1),
    requirementVersion: short.min(1),
    contextSha256: z.string().length(64),
    status: z.enum(["Requested", "Accepted record"]),
    rationale: text.min(1),
    scope: text.min(1),
    actor: short.min(1),
    at: z.iso.datetime(),
    reviewDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    expiresAt: z.iso.datetime(),
  })
  .strict();
export const userThreatSchema = z
  .object({
    id,
    title: short.min(1),
    subject: short.min(1),
    scenario: text.min(1),
    impact: text.min(1),
    actorAssumptions: text.min(1),
    preventive: text,
    detective: text,
    response: text,
    owner: short,
    priority: z.enum(["Unknown", "Low", "Medium", "High"]),
    priorityRationale: text,
    disposition: z.enum([
      "Needs review",
      "Mitigation proposed",
      "Mitigation documented",
      "Risk acceptance recorded",
    ]),
    at: z.iso.datetime(),
    actor: short.min(1),
  })
  .strict();
export const securityAnnotationsSchema = z
  .object({
    version: z.number().int().nonnegative(),
    facts: z.array(factSchema).max(300),
    exceptions: z.array(exceptionSchema).max(100),
    threats: z.array(userThreatSchema).max(40),
  })
  .strict();
export type SecurityAnnotations = z.infer<typeof securityAnnotationsSchema>;
export const emptySecurityAnnotations = (): SecurityAnnotations => ({
  version: 0,
  facts: [],
  exceptions: [],
  threats: [],
});
export type SecurityEvidence = {
  revisionId: string;
  subject: string;
  field: string;
  quote: string;
  kind:
    | "Saved design"
    | "Requirement"
    | "Assumption"
    | "User confirmation"
    | "Platform declaration"
    | "Published capability";
  sourceVersion?: string;
};
export type SecurityFinding = {
  id: string;
  section:
    | "Service controls"
    | "Account and organisation"
    | "Connections"
    | "Workload threats";
  subject: string;
  subjectLabel: string;
  category: string;
  title: string;
  controlId?: string;
  awsSeverity?: string;
  controlReference?: { standard: string; id?: string; mapping: string; reviewedAt: string; coverageNotes: string };
  requirementVersion: string;
  applicability: "Applicable" | "Not applicable" | "Unresolved";
  applicabilityReason: string;
  documentation: "Documented" | "Needs clarification" | "Conflict";
  provision:
    | "Workload responsibility"
    | "Centrally provided declaration"
    | "Planned"
    | "Unknown";
  implementation: "Not assessed in this release";
  requiredBehaviour: string;
  decision: string;
  responsibility: string;
  owner: string;
  question: string;
  evidence: SecurityEvidence[];
  guidance: string[];
  unsupported?: boolean;
  exception: "None" | "Requested" | "Accepted record" | "Expired" | "Needs review";
  exceptionReason?: string;
  ownershipIssue?: string;
  exceptionRecord?: z.infer<typeof exceptionSchema>;
  threat?: {
    origin: string;
    context: "Potential threat" | "Needs context";
    scenario: string;
    impact: string;
    actorAssumptions: string;
    preventive: string;
    detective: string;
    response: string;
    linkedControls: string[];
    connectionIds: string[];
    priority: string;
    priorityBasis: string;
    disposition: string;
    change: "New" | "Changed" | "Unchanged";
  };
};
export type SecurityReport = {
  enterprise?: import("./enterprise.ts").EnterpriseReport;
  awsCoverage?:AwsCoverageSnapshot;
  id: string;
  createdAt: string;
  inputSha256: string;
  contextSha256: string;
  projectId: string;
  revisionId: string;
  revisionNumber: number;
  provider: "AWS" | "Azure";
  scopeLabel: "Design documentation — implementation not assessed";
  assessmentContext: "Frozen revision policy" | "Current selection assessment";
  versions: {
    rules: string;
    rulesSha256?: string;
    threatsSha256?: string;
    catalogue: string;
    catalogueSha256: string;
    threats: string;
    serviceIdentity: string;
    coverageSha256?:string;
  };
  binding: {
    designSha256: string;
    mermaidSha256: string;
    annotationsSha256: string;
    policySha256: string;
    enterpriseSha256?:string;
  };
  policy: SecurityPolicy;
  catalogue: unknown;
  annotations: SecurityAnnotations;
  findings: SecurityFinding[];
  limitations: string[];
  comparison: {
    previousReportId: string | null;
    addedFindingIds: string[];
    changedFindingIds: string[];
    removedFindingIds: string[];
    baselineChanged: boolean;
    profileChanged: boolean;
    catalogueChanged: boolean;
    newThreatIds: string[];
    changedThreatIds: string[];
    removedThreatIds: string[];
  };
};
export const securityRequestSchema = z
  .object({
    revisionId: id,
    context: z.enum(["frozen", "current"]),
    expectedAnnotationsVersion: z.number().int().nonnegative().optional(),
    annotations: securityAnnotationsSchema.optional(),
    previousReportId: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
export const securityStarterTopics = [
  "Workforce identity and privileged access",
  "Account separation and guardrails",
  "Audit logging and monitoring",
  "Incident ownership",
  "Encryption and key ownership",
  "Public exposure",
  "Data classification, residency and retention",
  "Backup and recovery",
  "Vulnerability ownership",
];
export function securityResolvePrompt(
  report: SecurityReport,
  f: SecurityFinding,
) {
  return `Read-only security clarification for saved design v${report.revisionNumber} (${report.revisionId}), finding ${f.id}, ${f.subjectLabel}. Required: ${f.requiredBehaviour}. Missing or conflicting: ${securityFindingGuidance(f)}. Ask me a focused question before making changes. Do not change the diagram, accept risk, waive requirements, approve infrastructure or claim verified implementation. Any later authorised design change must start from the latest saved revision and preserve unrelated decisions.`;
}
export function securityMarkdown(r: SecurityReport) {
  return `# Design security register — v${r.revisionNumber}\n\n${r.scopeLabel}\n\nProvider: ${r.provider}\nContext: ${r.assessmentContext}\nReport: ${r.id}\nBinding: ${r.inputSha256}\nRules: ${r.versions.rules}\nCatalogue: ${r.versions.catalogue} (${r.versions.catalogueSha256})\nBaseline: ${r.policy.baseline?.name || "No account baseline"} v${r.policy.baseline?.version || "—"}\nProfile: ${r.policy.profile?.name || "None"} v${r.policy.profile?.version || "—"}\n\n## Coverage limits\n${r.limitations.map((l) => "- " + l).join("\n")}\n\n${r.findings.map((f) => `## ${f.title}\n\n${f.section} / ${f.subjectLabel}\n${f.controlId ? "Control: " + f.controlId + "\n" : ""}${f.controlReference ? "Control source: " + f.controlReference.standard + (f.controlReference.id ? " / " + f.controlReference.id : "") + "\nMapping: " + f.controlReference.mapping + "; reviewed " + f.controlReference.reviewedAt + "\nScope: " + f.controlReference.coverageNotes + "\n" : ""}Applicability: ${f.applicability} — ${f.applicabilityReason}\nDesign documentation: ${securityStatusLabel(f)}\nProvision: ${f.provision}\nImplementation: ${f.implementation}\nException: ${f.exception}${f.exceptionReason ? " — " + f.exceptionReason : ""}\nRequired: ${f.requiredBehaviour}\nDecision: ${securityMarkdownValue(f.decision) || "Not documented"}\nResponsibility: ${f.responsibility}; owner: ${f.owner || "Unresolved"}\nGuidance: ${securityFindingGuidance(f)}\n${f.threat ? "Threat: " + JSON.stringify(f.threat) + "\n" : ""}${f.exceptionRecord ? "Exception record: " + JSON.stringify(f.exceptionRecord) + "\n" : ""}Evidence:\n${uniqueSecurityEvidence(f.evidence).map((e) => "- " + e.kind + " (" + e.field + "): " + securityMarkdownValue(e.quote)).join("\n")}\nGuidance: ${f.guidance.join(", ")}\n`).join("\n")}\n## Frozen report metadata and annotations\n\n\x60\x60\x60json\n${JSON.stringify({ versions: r.versions, binding: r.binding, policy: r.policy, ...(r.enterprise?{enterprise:r.enterprise}:{}), annotations: r.annotations, comparison: r.comparison }, null, 2)}\n\x60\x60\x60\n`;
}
