import { publicationReference } from "./view.ts";
import { sha256Hex } from "../review-hash.ts";
import { z } from "zod";
import { architectDesignSchema } from "../../shared/architecture.ts";
import { designSnapshotSchema } from "../../shared/design-snapshot.ts";
import type { DesignSnapshot } from "../../shared/design-snapshot.ts";
import {
  ENTERPRISE_RULES_VERSION,
  organisationSchema,
  organisationalUnitSchema,
  enterpriseAccountSchema,
  enterpriseAssociationSchema,
  enterpriseContextSchema,
  validateEnterpriseCatalog,
  validateAssociation,
  validateProviderEvidence,
  latestPublications,
  expectedCapabilities,
  frozenEvidence,
  consumerDecisionGap,
  assessDependencies,
  enterpriseScopeProjection,
} from "../../shared/enterprise.ts";
import type {
  EnterpriseCatalog,
  EnterpriseContext,
  CapabilityPublication,
} from "../../shared/enterprise.ts";
const sha = (v: unknown) =>
  sha256Hex(JSON.stringify(v));
export {
  enterpriseMutationSchema,
  enterpriseProjectRequestSchema,
} from "../../shared/enterprise-api.ts";
import { enterpriseProjectRequestSchema } from "../../shared/enterprise-api.ts";
import type { EnterpriseMutation } from "../../shared/enterprise-api.ts";
export type { EnterpriseMutation } from "../../shared/enterprise-api.ts";
export const sourceFacts = (snapshot: DesignSnapshot) => {
  const s = designSnapshotSchema.parse(snapshot);
  if (
    s.provider !== "AWS" ||
    s.kind === "agent" ||
    !s.revision.architecture.design
  )
    throw Error("Choose a saved AWS architecture.");
  return s;
};
export function newContext(
  c: EnterpriseCatalog,
  s: DesignSnapshot,
  a: z.infer<typeof enterpriseAssociationSchema>,
  previous?: EnterpriseContext,
): EnterpriseContext {
  const d = architectDesignSchema.parse(s.revision.architecture.design);
  validateAssociation(c, a, d);
  const org = c.organisations.find((o) => o.id === a.organisationId)!;
  const context: EnterpriseContext = {
    version: 1,
    id: globalThis.crypto.randomUUID(),
    rulesVersion: ENTERPRISE_RULES_VERSION,
    catalogVersion: c.version,
    catalogSha256: sha(c),
    frozenAt: new Date().toISOString(),
    region: s.region,
    organisation: structuredClone(org),
    ous: structuredClone(c.ous.filter((o) => o.organisationId === org.id)),
    accounts: structuredClone(
      c.accounts.filter((o) => a.ownedAccountIds.includes(o.id)),
    ),
    ownedAccountIds: [...a.ownedAccountIds],
    placements: Object.fromEntries(
      d.graph.nodes.map((n) => [n.id, a.placements[n.id] || null]),
    ),
    rules: structuredClone(c.rules.filter((r) => r.organisationId === org.id)),
    dependencies: [],
  };
  const expectations = expectedCapabilities(context, s.region),
    ids = new Set([
      ...expectations.map((e) => e.capabilityId),
      ...(previous?.organisation.id === org.id
        ? previous.dependencies.map((d) => d.capabilityId)
        : []),
    ]);
  const ruleIds = new Set(
    expectations.flatMap((e) => e.rules.map((r) => r.id)),
  );
  const fullRules = context.rules.filter((r) => ruleIds.has(r.id));
  context.rulesSha256 = sha(fullRules);
  context.rules = fullRules.map((r) => ({
    ...r,
    scope: enterpriseScopeProjection(r.scope, a.ownedAccountIds),
  }));
  if (ids.size > 20)
    throw Error(
      "This design exceeds the limit of 20 direct shared capability references. Narrow the scope rules.",
    );
  context.dependencies = [...ids].map((id) => {
    const prior =
      previous?.organisation.id === org.id
        ? previous.dependencies.find((d) => d.capabilityId === id)
        : undefined;
    return prior
      ? structuredClone(prior)
      : {
          capabilityId: id,
          publication: null,
          adopted: false,
          decisions: [],
          exception: null,
        };
  });
  // Changed scope requires review; do not carry an exception as an applicable waiver.
  return enterpriseContextSchema.parse(context);
}
export async function mutateCatalog(
  c: EnterpriseCatalog,
  input: EnterpriseMutation,
  resolveSource: (
    projectId: string,
    revisionId: string,
  ) => Promise<DesignSnapshot>,
  actor: string,
  pricing?: (s: DesignSnapshot) => Promise<unknown>,
): Promise<EnterpriseCatalog> {
  if (input.expectedVersion !== c.version)
    throw Object.assign(
      Error(
        "Your organisation changed in another session. Reload before saving; your draft is preserved.",
      ),
      { status: 409 },
    );
  const next = structuredClone(c),
    op = input.operation;
  function replace<T extends { id: string; version: number }>(
    rows: T[],
    value: T,
  ) {
    const index = rows.findIndex((r) => r.id === value.id),
      previous = index < 0 ? null : rows[index];
    if (value.version !== (previous ? previous.version + 1 : 1))
      throw Object.assign(
        Error("This record version changed. Reload before saving."),
        { status: 409 },
      );
    if (
      previous &&
      "organisationId" in previous &&
      (previous as any).organisationId !== (value as any).organisationId
    )
      throw Error("Move records only within their existing organisation.");
    if (index < 0) rows.push(value);
    else rows[index] = value;
  }
  switch (op.kind) {
    case "organisation":
      replace(next.organisations, op.value);
      break;
    case "ou":
      replace(next.ous, op.value);
      break;
    case "account":
      replace(next.accounts, op.value);
      break;
    case "rule":
      replace(next.rules, op.value);
      break;
    case "draft": {
      const s = sourceFacts(
          await resolveSource(
            op.value.sourceProjectId,
            op.value.sourceRevisionId,
          ),
        ),
        context = s.revision.architecture.enterprise;
      if (!context || context.organisation.id !== op.value.organisationId)
        throw Error(
          "Associate the source design with this organisation first.",
        );
      if (
        op.value.definition.providerAccountIds.some(
          (id) => !context.ownedAccountIds.includes(id),
        )
      )
        throw Error(
          "Provider accounts must be owned by the exact source revision.",
        );
      validateProviderEvidence(
        op.value.definition,
        s.revision.architecture.design!,
      );
      const existing = next.drafts.find((d) => d.id === op.value.id);
      if (existing && existing.definition.id !== op.value.definition.id)
        throw Error("A draft cannot change capability identity.");
      replace(next.drafts, op.value);
      break;
    }
    case "publish": {
      const draft = next.drafts.find(
        (d) => d.id === op.draftId && d.version === op.draftVersion,
      );
      if (!draft)
        throw Error("The reviewed draft version is no longer available.");
      if (
        !next.organisations.some(
          (o) => o.id === draft.organisationId && !o.retired,
        ) ||
        draft.definition.providerAccountIds.some(
          (id) => !next.accounts.some((a) => a.id === id && !a.retired),
        )
      )
        throw Error(
          "The provider organisation or account is retired. Review the source before publishing.",
        );
      const s = sourceFacts(
        await resolveSource(draft.sourceProjectId, draft.sourceRevisionId),
      );
      validateProviderEvidence(
        draft.definition,
        s.revision.architecture.design!,
      );
      const context = s.revision.architecture.enterprise;
      if (
        !context ||
        context.organisation.id !== draft.organisationId ||
        draft.definition.providerAccountIds.some(
          (id) => !context.ownedAccountIds.includes(id),
        )
      )
        throw Error(
          "The source account context does not match the reviewed capability.",
        );
      let cost: unknown = null;
      try {
        cost = pricing ? await pricing(s) : null;
      } catch {
        /* Explicit unavailable pricing remains frozen, never zero. */
      }
      const source = {
        projectId: s.projectId,
        revisionId: s.revision.id,
        revisionNumber: s.revision.number,
        name: s.name,
        provider: "AWS" as const,
        region: s.region,
        design: structuredClone(s.revision.architecture.design!),
        policy: s.revision.architecture.securityPolicy || null,
        profile: s.revision.architecture.profile || null,
        pricing: cost,
        sha256: sha(s),
      };
      const p: CapabilityPublication = {
        id: draft.definition.id,
        version:
          Math.max(
            0,
            ...next.publications
              .filter((p) => p.id === draft.definition.id)
              .map((p) => p.version),
          ) + 1,
        organisationId: draft.organisationId,
        publishedAt: new Date().toISOString(),
        publishedBy: actor,
        definition: structuredClone(draft.definition),
        source,
        providerAccounts: context.accounts.filter((a) =>
          draft.definition.providerAccountIds.includes(a.id),
        ),
        withdrawn: false,
      };
      next.publications.push(p);
      break;
    }
    case "withdraw": {
      const p = next.publications
        .filter((p) => p.id === op.capabilityId)
        .sort((a, b) => b.version - a.version)[0];
      if (!p) throw Error("Publication not found.");
      next.publications.push({
        ...structuredClone(p),
        version: p.version + 1,
        publishedAt: new Date().toISOString(),
        publishedBy: actor,
        withdrawn: true,
      });
      break;
    }
    case "import": {
      const preview = previewEnterpriseImport(c, op.text);
      if (preview.sha256 !== op.previewHash)
        throw Error(
          "Import changed after preview. Preview the exact file again.",
        );
      for (const r of preview.organisations) replace(next.organisations, r);
      for (const r of preview.ous) replace(next.ous, r);
      for (const r of preview.accounts) replace(next.accounts, r);
      next.imports.push({
        id: globalThis.crypto.randomUUID(),
        at: new Date().toISOString(),
        sha256: preview.sha256,
        format: preview.format,
        records:
          preview.organisations.length +
          preview.ous.length +
          preview.accounts.length,
      });
      break;
    }
  }
  next.version++;
  return validateEnterpriseCatalog(next);
}
export function mutateEnterpriseRevision(
  c: EnterpriseCatalog,
  snapshot: DesignSnapshot,
  raw: unknown,
  actor: string,
  availableProjectIds: string[],
) {
  const input = enterpriseProjectRequestSchema.parse(raw),
    s = sourceFacts(snapshot);
  if (input.revisionId !== s.revision.id)
    throw Object.assign(
      Error(
        "The design revision changed. Reload before saving enterprise context.",
      ),
      { status: 409 },
    );
  if (input.expectedCatalogVersion !== c.version)
    throw Object.assign(
      Error(
        "The organisation inventory changed. Reload and review it before saving.",
      ),
      { status: 409 },
    );
  const previous = s.revision.architecture.enterprise,
    op = input.operation;
  let context: EnterpriseContext | undefined;
  if (op.kind === "associate")
    context = newContext(c, s, op.association, previous);
  else if (op.kind === "detach") context = undefined;
  else {
    if (!previous)
      throw Error("Associate this AWS design with an organisation first.");
    context =
      op.kind === "refresh"
        ? newContext(
            c,
            s,
            {
              organisationId: previous.organisation.id,
              ownedAccountIds: previous.ownedAccountIds,
              placements: previous.placements,
            },
            previous,
          )
        : structuredClone(previous);
    if (op.kind !== "refresh") {
      const dep = context.dependencies.find(
        (d) => d.capabilityId === op.capabilityId,
      );
      if (!dep)
        throw Error(
          "This capability is not expected or accepted in the saved design.",
        );
      if (op.kind === "adopt") {
        const p = c.publications.find(
            (p) =>
              p.id === op.capabilityId && p.version === op.publicationVersion,
          ),
          latest = latestPublications(c, context.organisation.id).find(
            (p) => p.id === op.capabilityId,
          );
        if (
          !p ||
          p.organisationId !== context.organisation.id ||
          p.withdrawn ||
          latest?.withdrawn ||
          !availableProjectIds.includes(p.source.projectId) ||
          p.source.projectId === s.projectId
        )
          throw Error(
            "The provider is unavailable, self-referential or belongs to another organisation.",
          );
        if (
          p.source.design &&
          typeof p.source.design === "object" &&
          "enterprise" in p.source.design
        )
          throw Error("Recursive publication evidence is unsupported.");
        const old = dep.publication;
        dep.publication = publicationReference(p);
        dep.adopted = true;
        dep.decisions = dep.decisions.filter((d) =>
          p.definition.obligations.some(
            (o) =>
              o.id === d.obligationId &&
              JSON.stringify(o) ===
                JSON.stringify(
                  old?.definition.obligations.find((q) => q.id === o.id),
                ),
          ),
        );
        dep.exception = null;
        dep.costDecision = null;
      } else if (op.kind === "decision") {
        const p = dep.publication;
        if (!p || !dep.adopted)
          throw Error(
            "Review and adopt a publication before documenting its obligations.",
          );
        if (new Set(op.decisions.map(d=>d.obligationId)).size !== op.decisions.length)
          throw Error("Record one decision for each consumer obligation.");
        for (const d of op.decisions) {
          const obligation = p.definition.obligations.find((o) => o.id === d.obligationId);
          if (
            !p.definition.obligations.some((o) => o.id === d.obligationId) ||
            !frozenEvidence(s.revision.architecture.design!, d.evidence)
          )
            throw Error(
              "Quote exact saved design evidence for each current obligation. Assumptions and unanswered questions cannot establish a decision.",
            );
          if (d.state === "documented") {
            const gap = consumerDecisionGap(context, s.revision.architecture.design!, obligation!, d);
            if (gap) throw Error(`${obligation!.title}: ${gap}. Record it as Needs clarification or resolve it in chat.`);
          }
        }
        const updates = new Map(op.decisions.map((d) => [d.obligationId, d]));
        dep.decisions = [
          ...dep.decisions.filter((d) => !updates.has(d.obligationId)),
          ...op.decisions,
        ];
        dep.exception = null;
      } else if (op.kind === "cost") {
        if (
          !frozenEvidence(s.revision.architecture.design!, op.decision.evidence)
        )
          throw Error(
            "Quote exact saved design evidence for cost attribution.",
          );
        if (
          op.decision.kind === "no-incremental-charge" &&
          op.decision.monthlyUsd !== 0
        )
          throw Error(
            "A no-incremental-charge decision has a zero monthly amount.",
          );
        dep.costDecision = op.decision;
      } else if (op.kind === "exception") {
        if (Date.parse(op.exception.expiresAt) <= Date.now())
          throw Error("Choose a future expiry for this exception.");
        dep.exception = { ...op.exception, actor, contextId: context.id };
      } else if (op.kind === "clear-exception") dep.exception = null;
    }
  }
  const revision = {
    ...structuredClone(s.revision),
    id: globalThis.crypto.randomUUID(),
    number: s.revision.number + 1,
    title:
      op.kind === "detach"
        ? "Organisation association removed"
        : op.kind === "adopt"
          ? "Shared capability version adopted"
          : op.kind === "decision"
            ? "Shared requirements documented"
            : op.kind === "exception"
              ? "Shared requirement exception recorded"
              : "Enterprise context updated",
    createdAt: new Date().toISOString(),
  };
  if (context)
    context.rulesVersion = ENTERPRISE_RULES_VERSION;
  if (context)
    revision.architecture.enterprise = enterpriseContextSchema.parse(context);
  else delete revision.architecture.enterprise;
  return {
    baseRevisionId: s.revision.id,
    revision,
    contextSha256: context ? sha(context) : null,
  };
}
export const enterpriseImportSchema = z
  .object({
    schemaVersion: z.literal(1),
    organisations: z.array(organisationSchema).max(10),
    ous: z.array(organisationalUnitSchema).max(2000),
    accounts: z.array(enterpriseAccountSchema).max(10000),
  })
  .strict();
function csvRows(text: string) {
  const rows: string[][] = [[]];
  let cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (ch === "," || ch === "\n")) {
      rows.at(-1)!.push(cell.trim());
      cell = "";
      if (ch === "\n") rows.push([]);
    } else if (ch !== "\r") cell += ch;
  }
  if (quoted) throw Error("CSV has an unclosed quoted field.");
  rows.at(-1)!.push(cell.trim());
  return rows.filter((r) => r.some(Boolean));
}
export function previewEnterpriseImport(c: EnterpriseCatalog, text: string) {
  if (Buffer.byteLength(text) > 2000000)
    throw Error("Keep enterprise imports below 2 MB.");
  let parsed: z.infer<typeof enterpriseImportSchema>,
    format: "csv" | "json" = "json";
  // Stable IDs are derived from the file hash and row labels, so confirmation
  // reproduces the preview rather than manufacturing a different import.
  const seed = sha(text),
    stable = (label: string) => {
      const h = sha256Hex(seed + label);
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
    };
  if (text.trim().startsWith("{"))
    parsed = enterpriseImportSchema.parse(JSON.parse(text));
  else {
    format = "csv";
    const rows = csvRows(text),
      headers = rows.shift() || [];
    for (const field of ["organisation", "ouPath", "name"])
      if (!headers.includes(field))
        throw Error("CSV needs organisation, ouPath and name columns.");
    parsed = { schemaVersion: 1, organisations: [], ous: [], accounts: [] };
    for (const [index, row] of rows.entries()) {
      if (row.length !== headers.length)
        throw Error(`CSV row ${index + 2} does not match its header.`);
      const r = Object.fromEntries(headers.map((h, i) => [h, row[i]])),
        org = c.organisations.find((o) => o.name === r.organisation) ||
          parsed.organisations.find((o) => o.name === r.organisation) || {
            id: stable("org:" + r.organisation),
            version: 1,
            name: r.organisation,
            description: "",
            retired: false,
          };
      if (
        !c.organisations.some((o) => o.id === org.id) &&
        !parsed.organisations.some((o) => o.id === org.id)
      )
        parsed.organisations.push(org);
      let parentId: string | null = null;
      for (const segment of r.ouPath.split("/").filter(Boolean)) {
        const found = [...c.ous, ...parsed.ous].find(
            (o) =>
              o.organisationId === org.id &&
              o.parentId === parentId &&
              o.name === segment,
          ),
          ou: z.infer<typeof organisationalUnitSchema> = found || {
            id: stable("ou:" + org.id + ":" + parentId + ":" + segment),
            version: 1,
            organisationId: org.id,
            parentId,
            name: segment,
            retired: false,
          };
        if (!found) parsed.ous.push(ou);
        parentId = ou.id;
      }
      parsed.accounts.push(
        enterpriseAccountSchema.parse({
          id: r.id || stable("account:" + index),
          version: 1,
          organisationId: org.id,
          ouId: parentId,
          name: r.name,
          purpose: r.purpose || "Workload",
          responsibilities: r.responsibilities || "",
          environment: r.environment || "",
          owner: r.owner || "",
          awsAccountId: r.awsAccountId || null,
          regions: r.regions ? r.regions.split(";").map((x) => x.trim()) : [],
          retired: false,
        }),
      );
    }
  }
  if (
    !parsed.organisations.length &&
    !parsed.ous.length &&
    !parsed.accounts.length
  )
    throw Error("The import is empty.");
  const next = structuredClone(c);
  for (const [key, rows] of [
    ["organisations", parsed.organisations],
    ["ous", parsed.ous],
    ["accounts", parsed.accounts],
  ] as const)
    for (const value of rows) {
      const list = next[key] as any[],
        existing = list.find((x) => x.id === value.id);
      if (existing) {
        if (value.version !== existing.version + 1)
          throw Error("Imported updates need the next exact record version.");
        if (
          "organisationId" in existing &&
          existing.organisationId !== (value as any).organisationId
        )
          throw Error("Imports cannot move records across organisations.");
        list.splice(list.indexOf(existing), 1, value);
      } else {
        if (value.version !== 1)
          throw Error("New imported records start at version 1.");
        if (
          list.some(
            (x) =>
              x.name.toLowerCase() === value.name.toLowerCase() &&
              (!("organisationId" in value) ||
                x.organisationId === value.organisationId) &&
              (!("parentId" in value) || x.parentId === value.parentId),
          )
        )
          throw Error(
            "Ambiguous duplicate name. Use an explicit existing record ID and next version for an update.",
          );
        list.push(value);
      }
    }
  validateEnterpriseCatalog(next);
  return {
    ...parsed,
    format,
    sha256: sha({ version: c.version, text }),
    baseVersion: c.version,
  };
}
export function enterpriseReport(
  s: DesignSnapshot,
  c?: EnterpriseCatalog,
  availableProjectIds?: string[],
  historical = false,
) {
  const context = s.revision.architecture.enterprise;
  if (!context || !s.revision.architecture.design) return null;
  const findings = assessDependencies(
    context,
    s.revision.architecture.design,
    s.region,
    {
      catalog: c,
      availableProjectIds,
      historical,
      now: historical ? context.frozenAt : new Date().toISOString(),
    },
  );
  const binding = {
    projectId: s.projectId,
    revisionId: s.revision.id,
    designSha256: sha(s),
    contextSha256: sha(context),
    rules: ENTERPRISE_RULES_VERSION,
  };
  return {
    id: sha({ binding, findings }),
    binding,
    context,
    findings,
    documented: findings.filter((f) => f.status === "Documented").length,
    total: findings.length,
    implementation: "not_assessed" as const,
    generatedAt: context.frozenAt,
  };
}
