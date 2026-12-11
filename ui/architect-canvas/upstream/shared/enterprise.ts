import { duplicateAwsScopeNodes } from "./aws-diagram-structure.ts";
import { resolveServiceIdentity } from "./service-identity.ts";
import { z } from "zod";
import type { ArchitectDesign } from "./architecture.ts";

export const ENTERPRISE_RULES_VERSION = "ostya-enterprise-v3";
export const enterpriseId = z.string().uuid();
const name = z.string().trim().min(1).max(120),
  prose = z.string().trim().max(4000),
  version = z.number().int().positive();
export const accountPurposes = [
  "Organisation Management",
  "Log Archive",
  "Security Tooling",
  "Network",
  "Shared Services",
  "Deployment / Engineering Tooling",
  "Observability / Operations",
  "Backup / Recovery",
  "Workload",
  "Sandbox",
] as const;
export const capabilityCategories = [
  "detection",
  "response",
  "log-archive",
  "network",
  "dns",
  "identity",
  "deployment",
  "observability",
  "backup",
  "custom",
] as const;
export const organisationSchema = z
  .object({
    id: enterpriseId,
    version,
    name,
    description: prose,
    retired: z.boolean(),
  })
  .strict();
export const organisationalUnitSchema = z
  .object({
    id: enterpriseId,
    version,
    organisationId: enterpriseId,
    parentId: enterpriseId.nullable(),
    name,
    retired: z.boolean(),
  })
  .strict();
export const enterpriseAccountSchema = z
  .object({
    id: enterpriseId,
    version,
    organisationId: enterpriseId,
    ouId: enterpriseId.nullable(),
    name,
    purpose: z.enum(accountPurposes),
    responsibilities: prose,
    environment: z.string().trim().max(100),
    owner: z.string().trim().max(120),
    awsAccountId: z
      .string()
      .regex(/^\d{12}$/)
      .nullable(),
    regions: z.array(z.string().regex(/^[a-z]{2}(?:-[a-z]+)+-\d$/)).max(30),
    retired: z.boolean(),
  })
  .strict();
export const capabilityScopeSchema = z
  .object({
    accountsSpecified: z.boolean().optional(),
    accountIds: z.array(enterpriseId).max(1000),
    ouIds: z.array(enterpriseId).max(200),
    includeDescendants: z.boolean(),
    excludeAccountIds: z.array(enterpriseId).max(1000),
    regions: z.array(z.string().min(1).max(80)).max(30),
    global: z.boolean(),
  })
  .strict();
export const enterpriseRuleSchema = z
  .object({
    id: enterpriseId,
    version,
    organisationId: enterpriseId,
    name,
    capabilityId: enterpriseId,
    scope: capabilityScopeSchema,
    effect: z.enum(["required", "excluded"]),
    retired: z.boolean(),
  })
  .strict();
export const capabilityEvidenceSchema = z
  .object({
    nodeId: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,31}$/)
      .nullable(),
    field: z.enum(["summary", "description", "review"]),
    quote: z.string().trim().min(1).max(1600),
  })
  .strict();
export const capabilityProposalSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
    name,
    category: z.enum(capabilityCategories),
    purpose: prose,
    serviceIds: z
      .array(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/))
      .min(1)
      .max(20),
    obligations: z
      .array(z.object({ id: name, title: name, description: prose }).strict())
      .max(20),
    unresolved: z.array(name).max(20),
  })
  .strict();
export const capabilityDefinitionSchema = z
  .object({
    id: enterpriseId,
    name,
    category: z.enum(capabilityCategories),
    purpose: prose,
    providerAccountIds: z.array(enterpriseId).min(1).max(20),
    scope: capabilityScopeSchema,
    owner: name,
    coverageConditions: prose,
    integrationRequirements: prose,
    integrationInputs: prose,
    integrationCodeRequired: z.boolean(),
    obligations: z
      .array(
        z
          .object({
            id: enterpriseId,
            title: name,
            description: prose,
            responsibility: z.enum([
              "infrastructure",
              "application",
              "operations",
            ]),
          })
          .strict(),
      )
      .max(30),
    claims: z
      .array(
        z
          .object({
            requirementId: z.string().trim().min(1).max(160),
            requirementVersion: z.string().trim().min(1).max(160),
            requirementText: z.string().trim().min(1).max(4000),
            statement: prose,
            evidence: z.array(capabilityEvidenceSchema).min(1).max(10),
          })
          .strict(),
      )
      .max(30),
    unresolved: z.array(name).max(30),
  })
  .strict();
// The publication source is a complete bounded saved architecture, supplied only
// by the controller. No recursive consumer expansion or artwork-based claims.
export const publicationSourceSchema = z
  .object({
    projectId: enterpriseId,
    revisionId: enterpriseId,
    revisionNumber: version,
    name,
    provider: z.literal("AWS"),
    region: z.string().min(1).max(80),
    design: z.unknown(),
    policy: z.unknown().nullable(),
    profile: z.unknown().nullable(),
    pricing: z.unknown().nullable(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export const capabilityPublicationSchema = z
  .object({
    id: enterpriseId,
    version,
    organisationId: enterpriseId,
    publishedAt: z.iso.datetime(),
    publishedBy: name,
    definition: capabilityDefinitionSchema,
    source: publicationSourceSchema,
    providerAccounts: z.array(enterpriseAccountSchema).min(1).max(20),
    withdrawn: z.boolean(),
    sharedAccountId: enterpriseId.optional(),
    endpoints: z.array(z.object({
      nodeId: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
      label: name,
      role: name,
      region: z.string().min(1).max(80).nullable(),
    }).strict()).max(48).optional(),
  })
  .strict();
export const capabilityDraftSchema = z
  .object({
    id: enterpriseId,
    version,
    organisationId: enterpriseId,
    sourceProjectId: enterpriseId,
    sourceRevisionId: enterpriseId,
    definition: capabilityDefinitionSchema,
  })
  .strict();
export const enterpriseCatalogSchema = z
  .object({
    schemaVersion: z.literal(1),
    version: z.number().int().nonnegative(),
    organisations: z.array(organisationSchema).max(10),
    ous: z.array(organisationalUnitSchema).max(2000),
    accounts: z.array(enterpriseAccountSchema).max(10000),
    rules: z.array(enterpriseRuleSchema).max(1000),
    drafts: z.array(capabilityDraftSchema).max(100),
    publications: z.array(capabilityPublicationSchema).max(1000),
    imports: z
      .array(
        z
          .object({
            id: enterpriseId,
            at: z.iso.datetime(),
            sha256: z.string(),
            format: z.enum(["json", "csv"]),
            records: z.number().int().positive(),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();
export type EnterpriseCatalog = z.infer<typeof enterpriseCatalogSchema>;
export type EnterpriseAccount = z.infer<typeof enterpriseAccountSchema>;
export type CapabilityDefinition = z.infer<typeof capabilityDefinitionSchema>;
export type CapabilityPublication = z.infer<typeof capabilityPublicationSchema>;
export type CapabilityScope = z.infer<typeof capabilityScopeSchema>;
export const emptyEnterpriseCatalog = (): EnterpriseCatalog => ({
  schemaVersion: 1,
  version: 0,
  organisations: [],
  ous: [],
  accounts: [],
  rules: [],
  drafts: [],
  publications: [],
  imports: [],
});
export const consumerDecisionSchema = z
  .object({
    obligationId: enterpriseId,
    state: z.enum(["documented", "unresolved", "conflict"]).optional(),
    reviewed: z.boolean().optional(),
    decision: z.string().trim().min(1).max(4000),
    owner: z.string().trim().max(120),
    evidence: capabilityEvidenceSchema,
  })
  .strict();
export const enterpriseExceptionSchema = z
  .object({
    owner: name,
    rationale: z.string().trim().min(1).max(2000),
    actor: name,
    expiresAt: z.iso.datetime(),
    contextId: enterpriseId,
  })
  .strict();
export const enterpriseDependencySchema = z
  .object({
    capabilityId: enterpriseId,
    publication: capabilityPublicationSchema.nullable(),
    adopted: z.boolean(),
    decisions: z.array(consumerDecisionSchema).max(30),
    exception: enterpriseExceptionSchema.nullable(),
    costDecision: z
      .object({
        kind: z.enum(["no-incremental-charge", "monthly-allowance"]),
        monthlyUsd: z.number().finite().min(0).max(1e12),
        reason: prose,
        owner: name,
        evidence: capabilityEvidenceSchema,
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
export const enterpriseContextSchema = z
  .object({
    version: z.literal(1),
    id: enterpriseId,
    rulesVersion: z.enum(["ostya-enterprise-v1", "ostya-enterprise-v2", ENTERPRISE_RULES_VERSION]),
    catalogVersion: z.number().int().nonnegative(),
    catalogSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    rulesSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    frozenAt: z.iso.datetime(),
    region: z.string().min(1).max(80).optional(),
    organisation: organisationSchema,
    ous: z.array(organisationalUnitSchema).max(200),
    accounts: z.array(enterpriseAccountSchema).max(1000),
    ownedAccountIds: z.array(enterpriseId).min(1).max(20),
    placements: z.record(
      z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
      z.union([enterpriseId, z.literal("external")]).nullable(),
    ),
    rules: z.array(enterpriseRuleSchema).max(1000),
    dependencies: z.array(enterpriseDependencySchema).max(20),
  })
  .strict();
export type EnterpriseContext = z.infer<typeof enterpriseContextSchema>;
export type EnterpriseDependency = z.infer<typeof enterpriseDependencySchema>;
export const enterpriseAssociationSchema = z
  .object({
    organisationId: enterpriseId,
    ownedAccountIds: z.array(enterpriseId).min(1).max(20),
    placements: z.record(
      z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
      z.union([enterpriseId, z.literal("external")]).nullable(),
    ),
  })
  .strict();
export type EnterpriseAssociation = z.infer<typeof enterpriseAssociationSchema>;
export function accountType(account: Pick<EnterpriseAccount, "purpose">) {
  return account.purpose === "Workload"
    ? "Workload account"
    : account.purpose === "Sandbox"
      ? "Sandbox account"
      : "Organisation account";
}
const distinct = (values: string[]) => new Set(values).size === values.length;
export function validateEnterpriseCatalog(c: EnterpriseCatalog) {
  enterpriseCatalogSchema.parse(c);
  for (const rows of [c.organisations, c.ous, c.accounts, c.rules, c.drafts])
    if (!distinct(rows.map((x) => x.id)))
      throw Error("Duplicate enterprise record identity.");
  if (!distinct(c.publications.map((p) => p.id + ":" + p.version)))
    throw Error("Duplicate published version.");
  const activeOrgs = c.organisations.filter((o) => !o.retired);
  if (!distinct(activeOrgs.map((o) => o.name.toLowerCase())))
    throw Error("Active organisation names must be distinct.");
  if (
    !distinct(
      c.accounts
        .filter((a) => !a.retired)
        .map((a) => a.organisationId + ":" + a.name.toLowerCase()),
    )
  )
    throw Error(
      "Active account names must be distinct within an organisation.",
    );
  if (
    !distinct(
      c.ous
        .filter((o) => !o.retired)
        .map(
          (o) =>
            o.organisationId +
            ":" +
            (o.parentId || "root") +
            ":" +
            o.name.toLowerCase(),
        ),
    )
  )
    throw Error("OU names must be distinct within their parent.");
  const awsIds = c.accounts
    .filter((a) => a.awsAccountId && !a.retired)
    .map((a) => a.awsAccountId!);
  if (!distinct(awsIds))
    throw Error(
      "An AWS account ID can belong to only one current organisation.",
    );
  for (const o of c.ous) {
    if (!c.organisations.some((org) => org.id === o.organisationId))
      throw Error("OU organisation not found.");
    let id: string | null = o.id;
    const seen = new Set<string>();
    while (id) {
      if (seen.has(id)) throw Error("OU hierarchy contains a cycle.");
      seen.add(id);
      const p = c.ous.find((row) => row.id === id);
      if (!p || p.organisationId !== o.organisationId)
        throw Error("OU parent must belong to the same organisation.");
      id = p.parentId;
    }
  }
  for (const a of c.accounts) {
    if (!c.organisations.some((o) => o.id === a.organisationId))
      throw Error("Account organisation not found.");
    if (
      a.ouId &&
      !c.ous.some(
        (o) => o.id === a.ouId && o.organisationId === a.organisationId,
      )
    )
      throw Error("Account OU must belong to the same organisation.");
  }
  for (const org of c.organisations) {
    if (
      c.accounts.filter((a) => a.organisationId === org.id && !a.retired)
        .length > 1000 ||
      c.ous.filter((o) => o.organisationId === org.id && !o.retired).length >
        200
    )
      throw Error("Organisation exceeds the inventory limit.");
  }
  for (const r of c.rules) {
    if (!activeOrgs.some((o) => o.id === r.organisationId) && !r.retired)
      throw Error("Select an active organisation for the rule.");
    validateScope(c, r.organisationId, r.scope);
  }
  for (const d of c.drafts) {
    validateScope(c, d.organisationId, d.definition.scope);
    for (const id of d.definition.providerAccountIds)
      if (
        !c.accounts.some(
          (a) => a.id === id && a.organisationId === d.organisationId,
        )
      )
        throw Error("Provider accounts must belong to this organisation.");
    if (!distinct(d.definition.claims.map((claim) => claim.requirementId)))
      throw Error("A capability can support each exact requirement only once.");
    if (!distinct(d.definition.obligations.map((o) => o.id)))
      throw Error("Obligation identities must be unique.");
  }
  return c;
}
export function validateScope(
  c: EnterpriseCatalog,
  org: string,
  s: CapabilityScope,
) {
  for (const id of [...s.accountIds, ...s.excludeAccountIds])
    if (!c.accounts.some((a) => a.id === id && a.organisationId === org))
      throw Error(
        "Scope account belongs to another organisation or is missing.",
      );
  for (const id of s.ouIds)
    if (!c.ous.some((o) => o.id === id && o.organisationId === org))
      throw Error("Scope OU belongs to another organisation or is missing.");
  if (s.global && s.regions.length)
    throw Error("Choose global coverage or explicit regions.");
}
export function insideOu(
  ous: EnterpriseContext["ous"],
  id: string | null,
  target: string,
  descendants: boolean,
) {
  const seen = new Set<string>();
  while (id) {
    if (id === target) return true;
    if (!descendants || seen.has(id)) return false;
    seen.add(id);
    id = ous.find((o) => o.id === id)?.parentId || null;
  }
  return false;
}
export function scopeMatch(
  scope: CapabilityScope,
  accounts: EnterpriseAccount[],
  ous: EnterpriseContext["ous"],
  region: string,
) {
  if (!accounts.length || !region || (!scope.global && !scope.regions.length))
    return "unresolved" as const;
  if (!scope.global && !scope.regions.includes(region))
    return "outside" as const;
  const matches = accounts.map(
    (a) =>
      !a.retired &&
      !scope.excludeAccountIds.includes(a.id) &&
      ((!scope.accountIds.length &&
        !scope.ouIds.length &&
        !scope.accountsSpecified) ||
        scope.accountIds.includes(a.id) ||
        scope.ouIds.some((id) =>
          insideOu(ous, a.ouId, id, scope.includeDescendants),
        )),
  );
  return matches.every(Boolean)
    ? ("matched" as const)
    : matches.some(Boolean)
      ? ("partial" as const)
      : ("outside" as const);
}
export function latestPublications(
  c: EnterpriseCatalog,
  organisationId: string,
) {
  return c.publications.filter(
    (p) =>
      p.organisationId === organisationId &&
      !c.publications.some((q) => q.id === p.id && q.version > p.version),
  );
}
export function validateAssociation(
  c: EnterpriseCatalog,
  a: EnterpriseAssociation,
  design: ArchitectDesign,
) {
  if (!c.organisations.some((o) => o.id === a.organisationId && !o.retired))
    throw Error("Choose an active organisation.");
  if (
    !distinct(a.ownedAccountIds) ||
    a.ownedAccountIds.some(
      (id) =>
        !c.accounts.some(
          (row) =>
            row.id === id &&
            row.organisationId === a.organisationId &&
            !row.retired,
        ),
    )
  )
    throw Error(
      "Choose distinct active owned accounts in the selected organisation.",
    );
  const nodes = new Set(design.graph.nodes.map((n) => n.id));
  for (const [id, account] of Object.entries(a.placements))
    if (account === "external") {
      const node = design.graph.nodes.find((n) => n.id === id),
        service = design.services.find((s) => s.nodeId === id);
      if (
        !node ||
        !service ||
        !["external", "actor"].includes(
          resolveServiceIdentity(
            {
              nodeId: id,
              label: node.label,
              role: service.role,
              description: service.description,
              customService: !!design.customServiceBindings?.some(
                (b) => b.nodeId === id,
              ),
            },
            "AWS",
          ).classification,
        )
      )
        throw Error(
          `“${node?.label || id}” needs an explicit external or human-actor definition before it can be placed outside owned accounts. Ask the architect to clarify its role, or leave its placement unresolved.`,
        );
    }
  for (const [id, account] of Object.entries(a.placements))
    if (
      !nodes.has(id) ||
      (account &&
        account !== "external" &&
        !a.ownedAccountIds.includes(account))
    )
      throw Error("Place only saved services in the selected owned accounts.");
}
export function frozenEvidence(
  design: ArchitectDesign,
  e: z.infer<typeof capabilityEvidenceSchema>,
) {
  const service = e.nodeId
    ? design.services.find((s) => s.nodeId === e.nodeId)
    : null;
  const value =
    e.field === "summary" && !e.nodeId
      ? design.summary
      : service && e.field !== "summary"
        ? service[e.field]
        : null;
  return !!value && value.includes(e.quote);
}
/** Explicit documentation decisions, not word-presence or implementation checks.
 * The user reviews the mapping, and the complete decision/owner/title must be
 * quoted together from an owned service. Older unreviewed records earn no credit.
 */
export function consumerDecisionGap(
  context: EnterpriseContext,
  design: ArchitectDesign | undefined,
  obligation: CapabilityDefinition["obligations"][number],
  decision: z.infer<typeof consumerDecisionSchema> | undefined,
): string | null {
  if (!decision) return "No consumer decision recorded";
  if (decision.state !== "documented") return decision.state === "conflict" ? "Consumer decision conflicts with the requirement" : "Consumer decision needs clarification or review";
  if (!decision.reviewed) return "Confirm that the saved decision addresses every part of this obligation";
  if (decision.owner.trim().length < 2) return "Name an accountable owner";
  const unknown = /\b(?:unknown|unresolved|unconfirmed|tbd|tbc|pending|assumptions?|assumed|not (?:yet )?(?:confirmed|agreed|decided|specified|documented|asserted)|no accountable (?:onboarding )?owner|open (?:question|decision)s?)\b/i;
  if (unknown.test(decision.owner) || unknown.test(decision.decision) || unknown.test(decision.evidence.quote)) return "Unconfirmed decisions and unresolved ownership cannot establish completion";
  const e = decision.evidence;
  if (!e.nodeId || !context.ownedAccountIds.includes(context.placements[e.nodeId] || "") || e.field !== "description" || !design || !frozenEvidence(design, e)) return "Quote an exact saved description from an owned workload service";
  if (!e.quote.includes(decision.decision) || !e.quote.includes(decision.owner) || !e.quote.includes(obligation.title)) return "The saved quote must contain the complete decision, named owner and exact obligation title";
  return null;
}
export function validateProviderEvidence(
  definition: CapabilityDefinition,
  design: ArchitectDesign,
) {
  for (const claim of definition.claims) {
    if (!claim.evidence.some((e) => e.quote.includes(claim.requirementText)))
      throw Error(
        "The provider evidence must explicitly document the exact required behaviour. A service name or category is insufficient.",
      );
    for (const e of claim.evidence)
      if (!frozenEvidence(design, e))
        throw Error(
          "Provider evidence must quote an exact saved service field or summary. Assumptions cannot establish coverage.",
        );
  }
}
export function expectedCapabilities(
  context: Pick<
    EnterpriseContext,
    "accounts" | "ownedAccountIds" | "ous" | "rules"
  >,
  region: string,
) {
  const accounts = context.ownedAccountIds
    .map((id) => context.accounts.find((a) => a.id === id))
    .filter((a): a is EnterpriseAccount => !!a);
  const ids = new Set(context.rules.map((r) => r.capabilityId));
  return [...ids].flatMap((id) => {
    const rules = context.rules.filter(
        (r) => r.capabilityId === id && !r.retired,
      ),
      matched = rules
        .map((rule) => ({
          rule,
          match: scopeMatch(rule.scope, accounts, context.ous, region),
        }))
        .filter((r) => r.match !== "outside");
    if (!matched.length) return [];
    return [
      {
        capabilityId: id,
        rules: matched.map((x) => x.rule),
        state: matched.some(
          (x) => x.match === "unresolved" || x.match === "partial",
        )
          ? ("unresolved" as const)
          : matched.some((x) => x.rule.effect === "excluded") &&
              matched.some((x) => x.rule.effect === "required")
            ? ("conflict" as const)
            : matched.every((x) => x.rule.effect === "excluded")
              ? ("excluded" as const)
              : ("expected" as const),
      },
    ];
  });
}
export type DependencyAssessment = {
  capabilityId: string;
  name: string;
  status:
    | "Expected"
    | "Provider missing"
    | "Outside scope"
    | "Scope gap"
    | "Conflict"
    | "Details missing"
    | "Documented"
    | "Needs review"
    | "Source deleted"
    | "Withdrawn"
    | "Exception recorded"
    | "Exception expired";
  gaps: string[];
  completed: number;
  total: number;
  creditedRequirementIds: string[];
  updateVersion: number | null;
  publication: CapabilityPublication | null;
  sharedCost: unknown;
  integrationGap: boolean;
};
export function assessDependencies(
  context: EnterpriseContext,
  design: ArchitectDesign | undefined,
  region: string,
  options: {
    catalog?: EnterpriseCatalog;
    availableProjectIds?: string[];
    now?: string;
    historical?: boolean;
  } = {},
): DependencyAssessment[] {
  const expectations = expectedCapabilities(context, region),
    ids = new Set([
      ...expectations.map((e) => e.capabilityId),
      ...context.dependencies.map((d) => d.capabilityId),
    ]);
  return [...ids].map((id) => {
    const d = context.dependencies.find((d) => d.capabilityId === id),
      p = d?.publication || null,
      e = expectations.find((e) => e.capabilityId === id),
      gaps: string[] = [],
      now = options.now || context.frozenAt;
    const relevant = context.ownedAccountIds
      .map((id) => context.accounts.find((a) => a.id === id))
      .filter((a): a is EnterpriseAccount => !!a);
    const latest = options.catalog?.publications
      .filter((p) => p.id === id)
      .sort((a, b) => b.version - a.version)[0];
    const sourceDeleted =
      !options.historical &&
      !!p &&
      !!options.availableProjectIds &&
      !options.availableProjectIds.includes(p.source.projectId);
    const changed =
      (!options.historical && !!context.region && context.region !== region) ||
      (!!options.catalog &&
        !options.historical &&
        (enterpriseContextChanged(context, options.catalog) ||
          !!p?.providerAccounts.some((old) => {
            const current = options.catalog!.accounts.find(
              (a) => a.id === old.id,
            );
            return (
              !current ||
              current.retired ||
              current.organisationId !== old.organisationId ||
              current.ouId !== old.ouId ||
              JSON.stringify(current.regions) !== JSON.stringify(old.regions)
            );
          })));
    let completed = 0;
    const obligations = p?.definition.obligations || [];
    for (const o of obligations) {
      const decision = d?.decisions.find((q) => q.obligationId === o.id);
      const gap = consumerDecisionGap(context, design, o, decision);
      if (gap)
        gaps.push(o.title + ": " + gap);
      else completed++;
    }
    if (p?.definition.unresolved.length) gaps.push(...p.definition.unresolved);
    if (p && !p.definition.claims.length)
      gaps.push("No evidence-backed coverage claims published");
    const scope = p
      ? scopeMatch(p.definition.scope, relevant, context.ous, region)
      : "unresolved";
    const updateVersion =
      !options.historical && latest && p && latest.version > p.version
        ? latest.version
        : null;
    let status: DependencyAssessment["status"] = "Expected";
    if (e?.state === "conflict") status = "Conflict";
    else if (e?.state === "excluded") status = "Outside scope";
    else if (sourceDeleted) status = "Source deleted";
    else if (p?.withdrawn || (!options.historical && latest?.withdrawn))
      status = "Withdrawn";
    else if (changed || updateVersion) status = "Needs review";
    else if (e?.state === "unresolved" || (p && scope !== "matched"))
      status = "Scope gap";
    else if (!p)
      status = options.historical || latest && (!options.availableProjectIds || options.availableProjectIds.includes(latest.source.projectId)) ? "Expected" : "Provider missing";
    else if (!d?.adopted) status = "Expected";
    else if (d.decisions.some(q=>q.state === "conflict")) status = "Conflict";
    else if (d.exception)
      status =
        d.exception.contextId !== context.id
          ? "Needs review"
          : Date.parse(d.exception.expiresAt) <= Date.parse(now)
            ? "Exception expired"
            : "Exception recorded";
    else if (gaps.length) status = "Details missing";
    else status = "Documented";
    if (!e && p && scope === "matched" && status === "Documented")
      status = "Documented";
    return {
      capabilityId: id,
      name:
        p?.definition.name ||
        latest?.definition.name ||
        e?.rules[0]?.name ||
        "Required shared capability",
      status,
      gaps,
      completed,
      total: obligations.length,
      creditedRequirementIds:
        status === "Documented"
          ? p!.definition.claims.map((c) => c.requirementId)
          : [],
      updateVersion,
      publication: p,
      sharedCost: p?.source.pricing || null,
      integrationGap: !!p?.definition.integrationCodeRequired,
    };
  });
}
export function enterpriseContextChanged(
  context: EnterpriseContext,
  c: EnterpriseCatalog,
) {
  // Renames and cosmetic labels do not invalidate substantive coverage.
  const substantiveAccount = (a: EnterpriseAccount) => ({
    id: a.id,
    organisationId: a.organisationId,
    ouId: a.ouId,
    purpose: a.purpose,
    environment: a.environment,
    owner: a.owner,
    responsibilities: a.responsibilities,
    regions: [...a.regions].sort(),
    retired: a.retired,
  });
  if (
    c.organisations.find((o) => o.id === context.organisation.id)?.retired !==
    context.organisation.retired
  )
    return true;
  if (
    context.ownedAccountIds.some((id) => {
      const old = context.accounts.find((a) => a.id === id),
        now = c.accounts.find((a) => a.id === id);
      return (
        !old ||
        !now ||
        JSON.stringify(substantiveAccount(old)) !==
          JSON.stringify(substantiveAccount(now))
      );
    })
  )
    return true;
  const rules = c.rules.filter(
    (r) => r.organisationId === context.organisation.id,
  );
  const current = {
    ...context,
    rules,
    accounts: c.accounts.filter(
      (a) => a.organisationId === context.organisation.id,
    ),
    ous: c.ous.filter((o) => o.organisationId === context.organisation.id),
  };
  const relevant = (value: typeof context) =>
    new Set(
      expectedCapabilities(value, context.region || "").flatMap((e) =>
        e.rules.map((r) => r.id),
      ),
    );
  const ids = new Set([...relevant(context), ...relevant(current)]);
  const substantiveRules = (rs: typeof rules) =>
    rs
      .filter((r) => ids.has(r.id))
      .map(({ version: _v, name: _n, ...r }) => ({
        ...r,
        scope: enterpriseScopeProjection(r.scope, context.ownedAccountIds),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  if (
    JSON.stringify(substantiveRules(rules)) !==
    JSON.stringify(substantiveRules(context.rules))
  )
    return true;
  const ancestors = (value: typeof context) => {
    const result: { id: string; parentId: string | null; retired: boolean }[] =
      [];
    const seen = new Set<string>();
    for (const id of context.ownedAccountIds) {
      let ou = value.accounts.find((a) => a.id === id)?.ouId;
      while (ou && !seen.has(ou)) {
        seen.add(ou);
        const row = value.ous.find((o) => o.id === ou);
        if (!row) break;
        result.push({
          id: row.id,
          parentId: row.parentId,
          retired: row.retired,
        });
        ou = row.parentId;
      }
    }
    return result.sort((a, b) => a.id.localeCompare(b.id));
  };
  return (
    JSON.stringify(ancestors(context)) !== JSON.stringify(ancestors(current))
  );
}
export function enterpriseGenerationGaps(
  context: EnterpriseContext | undefined,
  design: ArchitectDesign | undefined,
): string[] {
  if (!context) return [];
  const gaps: string[] = [];
  if (context.ownedAccountIds.length > 1)
    gaps.push(
      "Multi-account code generation is not supported in this release. Design and assessment remain available.",
    );
  if (design && design.graph.nodes.some((n) => !context.placements[n.id]))
    gaps.push(
      "Document the account placement of every service before generation.",
    );
  if (context.dependencies.some((d) => !d.publication || !d.adopted))
    gaps.push(
      "Review and document the required shared-capability integration contract before generation. Expected links are not provisioned resources.",
    );
  if (
    context.dependencies.some(
      (d) => d.publication?.definition.integrationCodeRequired,
    )
  )
    gaps.push(
      "Platform support needed: cross-design integration code generation is not supported in this release.",
    );
  return gaps;
}
export function preserveEnterpriseContext(
  context: EnterpriseContext | undefined,
  design: ArchitectDesign,
) {
  if (!context) return undefined;
  const next = structuredClone(context);
  const topology = design.awsTopology;
  const hints = topology?.presentation;
  const boundaries = new Map(topology?.boundaries.map(boundary => [boundary.id, boundary]));
  const homes = new Map(topology?.placements.map(placement => [placement.nodeId, placement.boundaryId]));
  const roles = new Map(design.services.map(service => [service.nodeId, service]));
  const selected = context.ownedAccountIds.length === 1 ?
    context.accounts.find(account => account.id === context.ownedAccountIds[0]) : undefined;
  next.placements = Object.fromEntries(design.graph.nodes.map(node => {
    const previous = context.placements[node.id];
    if (previous || !hints) return [node.id, previous ?? null];
    let root = boundaries.get(homes.get(node.id) ?? "");
    while (root?.parentId) root = boundaries.get(root.parentId);
    const service = roles.get(node.id);
    const identity = service && resolveServiceIdentity({ ...service, label: node.label }, "AWS").classification;
    if (root?.kind === "external" && (identity === "actor" || identity === "external")) return [node.id, "external"];
    if (root?.kind === "account" && selected && root.label === selected.name &&
        identity !== "actor" && identity !== "external") return [node.id, selected.id];
    return [node.id, null];
  }));
  return next;
}
export function assertEnterpriseTransition(
  before: ArchitectDesign | undefined,
  after: ArchitectDesign | null,
  context: EnterpriseContext | undefined,
  latestRequest = "",
) {
  if (!context || !before || !after) return;
  const escape = (value: string) =>
    value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const commanded = (command: string) =>
    new RegExp(
      "^(?:(?:please|can you)\\s+)?" + command + "[.!?]?\\s*$",
      "im",
    ).test(latestRequest);
  const removed = new Set(
    before.graph.nodes
      .filter((node) =>
        commanded("(?:remove|delete)\\s+(?:the\\s+)?" + escape(node.label)),
      )
      .map((n) => n.id),
  );
  const afterIds = new Set(after.graph.nodes.map((n) => n.id));
  if (before.awsTopology && after.awsTopology) {
    const afterFrames = new Map(after.awsTopology.boundaries.map(frame => [frame.id, frame]));
    const previousFrames = new Map(before.awsTopology.boundaries.map(frame => [frame.id, frame]));
    const homes = new Map(before.awsTopology.placements.map(placement => [placement.nodeId, placement.boundaryId]));
    const anchored = new Set([
      ...(before.capabilityProposals ?? []).flatMap(item => item.serviceIds),
      ...(before.customServiceBindings ?? []).map(item => item.nodeId),
      ...(before.awsTopology.presentation?.references ?? []).map(item => item.nodeId),
    ]);
    for (const node of duplicateAwsScopeNodes(before.graph, before.awsTopology)) {
      const id = homes.get(node) ?? "";
      const previous = previousFrames.get(id), current = afterFrames.get(id);
      if (!afterIds.has(node) && !anchored.has(node) && current && current.kind === previous?.kind &&
          current.parentId === previous.parentId && current.label === previous.label)
        removed.add(node);
    }
  }
  if (
    before.graph.nodes.some((n) => !afterIds.has(n.id) && !removed.has(n.id)) ||
    before.graph.edges.some((e) => {
      if (removed.has(e.from) || removed.has(e.to)) return false;
      const from = before.graph.nodes.find((n) => n.id === e.from)!.label,
        to = before.graph.nodes.find((n) => n.id === e.to)!.label;
      if (
        commanded("disconnect\\s+" + escape(from) + "\\s+from\\s+" + escape(to))
      )
        return false;
      return (
        before.graph.edges.filter((q) => q.from === e.from && q.to === e.to)
          .length >
        after.graph.edges.filter((q) => q.from === e.from && q.to === e.to)
          .length
      );
    })
  )
    throw Error(
      "The architect omitted an existing enterprise service or connection. Earlier revisions are preserved. To remove one deliberately, make an explicit request such as “Remove " +
        before.graph.nodes[0].label +
        ".” or “Disconnect [source service name] from [target service name].”",
    );
}

export const enterpriseReferenceNodeId = (id: string) =>
  "enterprise_" + id.replaceAll("-", "");
export type EnterpriseReport = {
  id: string;
  binding: {
    projectId: string;
    revisionId: string;
    designSha256: string;
    contextSha256: string;
    rules: string;
  };
  context: EnterpriseContext;
  findings: DependencyAssessment[];
  documented: number;
  total: number;
  implementation: "not_assessed";
  generatedAt: string;
};
export function enterpriseMarkdown(r: EnterpriseReport) {
  return `# Shared architecture documentation\n\nOrganisation: ${r.context.organisation.name}\nRevision: ${r.binding.revisionId}\nRules: ${r.binding.rules}\nContext hash: ${r.binding.contextSha256}\n${r.documented} of ${r.total} dependencies documented. Implementation not assessed.\n\n${r.findings.map((f) => `## ${f.name}\n\nStatus: ${f.status}\nPublication: ${f.publication?.version || "Not adopted"}\nSource: ${f.publication?.source.name || "Provider missing"} (${f.publication?.source.revisionId || "Unresolved"})\nObligations: ${f.completed}/${f.total}\nGaps: ${f.gaps.join("; ") || "None recorded"}\nSupported requirement IDs: ${f.creditedRequirementIds.join(", ") || "None"}\nShared-platform pricing is separate, non-additive context; no allocation.\n`).join("\n")}\n## Frozen context and evidence\n\n\x60\x60\x60json\n${JSON.stringify(r, null, 2)}\n\x60\x60\x60\n`;
}
export type EnterpriseNotice = {
  kind: "enterprise";
  id: string;
  projectId: string;
  title: string;
  detail: string;
  at: string;
  readAt?: string;
  dismissedAt?: string;
};
export const enterpriseNoticeMutationSchema = z
  .object({
    action: z.enum(["read", "dismiss", "restore"]),
    ids: z
      .array(z.string().regex(/^[a-f0-9]{64}$/))
      .min(1)
      .max(100),
  })
  .strict();

export function enterpriseCostItems(
  context: EnterpriseContext,
  design: ArchitectDesign,
) {
  return context.dependencies.map((d) => {
    const decision = d.costDecision,
      valid = !!decision && frozenEvidence(design, decision.evidence);
    return {
      id: d.capabilityId,
      name:
        d.publication?.definition.name ||
        context.rules.find((r) => r.capabilityId === d.capabilityId)?.name ||
        "Shared capability",
      state: valid ? ("documented" as const) : ("unresolved" as const),
      monthlyUsd: valid
        ? decision.kind === "no-incremental-charge"
          ? 0
          : decision.monthlyUsd
        : null,
      allowance: valid && decision.kind === "monthly-allowance",
      reason: valid
        ? decision.reason
        : "Workload-attributable connectivity, transfer and usage charges have not been explicitly documented. Shared-platform costs are separate, not zero.",
    };
  });
}
/** Bounded design evidence for reviews; never include provider graphs, images,
 * pricing payloads or recursive support claims in model context. */
export function enterpriseReviewEvidence(context: EnterpriseContext) {
  return {
    rulesVersion: context.rulesVersion,
    organisation: {
      id: context.organisation.id,
      name: context.organisation.name,
    },
    ownedAccounts: context.accounts.filter((a) =>
      context.ownedAccountIds.includes(a.id),
    ),
    placements: context.placements,
    rules: context.rules,
    dependencies: context.dependencies.map((d) => ({
      capabilityId: d.capabilityId,
      adopted: d.adopted,
      publication: d.publication
        ? {
            id: d.publication.id,
            version: d.publication.version,
            sourceRevisionId: d.publication.source.revisionId,
            sourceSha256: d.publication.source.sha256,
            definition: d.publication.definition,
          }
        : null,
      decisions: d.decisions,
      exception: d.exception,
    })),
    limit:
      "Frozen documentation only. Expected links and central declarations do not establish onboarded coverage or verified implementation.",
  };
}
export function enterprisePrincipleInput(context: EnterpriseContext) {
  const evidence = enterpriseReviewEvidence(context);
  return {
    ...evidence,
    organisation: { id: context.organisation.id },
    ownedAccounts: evidence.ownedAccounts.map(
      ({ version: _v, name: _n, ...account }) => account,
    ),
    rules: evidence.rules.map(({ version: _v, name: _n, ...rule }) => rule),
  };
}

export function enterpriseScopeProjection(
  scope: CapabilityScope,
  ownedAccountIds: string[],
): CapabilityScope {
  return {
    accountsSpecified: scope.accountsSpecified || scope.accountIds.length > 0,
    accountIds: scope.accountIds
      .filter((id) => ownedAccountIds.includes(id))
      .sort(),
    ouIds: [...scope.ouIds].sort(),
    includeDescendants: scope.includeDescendants,
    excludeAccountIds: scope.excludeAccountIds
      .filter((id) => ownedAccountIds.includes(id))
      .sort(),
    regions: [...scope.regions].sort(),
    global: scope.global,
  };
}

export function enterpriseChangeFingerprint(
  context: EnterpriseContext,
  catalog: EnterpriseCatalog,
) {
  const current = {
    ...context,
    accounts: catalog.accounts.filter(
      (a) => a.organisationId === context.organisation.id,
    ),
    ous: catalog.ous.filter(
      (o) => o.organisationId === context.organisation.id,
    ),
    rules: catalog.rules.filter(
      (r) => r.organisationId === context.organisation.id,
    ),
  };
  const ids = new Set(
    [
      ...expectedCapabilities(context, context.region || ""),
      ...expectedCapabilities(current, context.region || ""),
    ].flatMap((e) => e.rules.map((r) => r.id)),
  );
  const rules = current.rules
    .filter((r) => ids.has(r.id))
    .map(({ name: _name, version: _version, ...r }) => ({
      ...r,
      scope: enterpriseScopeProjection(r.scope, context.ownedAccountIds),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const accounts = current.accounts
    .filter((a) => context.ownedAccountIds.includes(a.id))
    .map(({ name: _name, version: _version, ...a }) => ({
      ...a,
      regions: [...a.regions].sort(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const ouIds = new Set<string>();
  for (const account of accounts) {
    let id = account.ouId;
    while (id && !ouIds.has(id)) {
      ouIds.add(id);
      id = current.ous.find((o) => o.id === id)?.parentId || null;
    }
  }
  return JSON.stringify({
    retired: catalog.organisations.find((o) => o.id === context.organisation.id)
      ?.retired,
    accounts,
    ous: current.ous
      .filter((o) => ouIds.has(o.id))
      .map((o) => ({ id: o.id, parentId: o.parentId, retired: o.retired }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    rules,
  });
}
