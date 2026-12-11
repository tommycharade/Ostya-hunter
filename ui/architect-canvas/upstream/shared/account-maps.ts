import { z } from "zod";
import { diagramSchema, iconProvider } from "./infrastructure/diagrams.ts";
import { folderNameKey, folderNameSchema, portfolioFoldersSchema } from "./portfolio.ts";
import type { PortfolioFolder } from "./portfolio.ts";
import type { Project, Revision } from "../src/lib/demo.ts";
import { awsTopologyIssues, awsTopologySchema } from "./aws-topology.ts";
import type { AwsTopology } from "./aws-topology.ts";
import type { ArchitectureDiagram } from "./infrastructure/diagrams.ts";

export const accountMapFileLimit = 500_000;
const sourceKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
const awsRegion = z.string().regex(/^[a-z]{2}(?:-[a-z0-9]+)+-\d$/);
const graphSchema = diagramSchema.refine(
  graph => graph.nodes.every(node => !node.icon || iconProvider(node.icon) === "aws"),
  "Account maps must use AWS service icons.",
);
export const accountMapIdentitySchema = z.object({
  source: sourceKey,
  view: sourceKey,
}).strict();
const edgeEvidenceSchema = z.object({
  edge: z.number().int().min(0).max(29),
  sources: z.array(z.object({
    operation: z.string().trim().min(1).max(100),
    detail: z.string().trim().min(1).max(600),
  }).strict()).min(1).max(6),
}).strict();
const contentShape = {
  region: awsRegion,
  graph: graphSchema,
  awsTopology: awsTopologySchema.optional(),
  coverage: z.string().trim().min(1).max(600),
  evidence: z.array(edgeEvidenceSchema).min(1).max(30),
};
function checkEvidence(value: { graph: ArchitectureDiagram; awsTopology?: AwsTopology; evidence: { edge: number }[] }, ctx: z.RefinementCtx) {
  if (value.evidence.length !== value.graph.edges.length ||
    new Set(value.evidence.map(item => item.edge)).size !== value.graph.edges.length ||
    value.evidence.some(item => item.edge >= value.graph.edges.length)) {
    ctx.addIssue({ code: "custom", message: "Each map connection needs its own evidence entry.", path: ["evidence"] });
  }
  if (value.awsTopology) for (const message of awsTopologyIssues(value.awsTopology, value.graph))
    ctx.addIssue({ code: "custom", message, path: ["awsTopology"] });
}
export const accountMapRevisionSchema = z.object({
  ...contentShape,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict().superRefine(checkEvidence);
const entrySchema = z.object({
  ...contentShape,
  ...accountMapIdentitySchema.shape,
  observedAt: z.iso.datetime(),
}).strict().superRefine(checkEvidence);
export const accountMapBundleSchema = z.object({
  format: z.literal("ostya-aws-account-maps-v1"),
  folders: z.array(z.object({
    name: folderNameSchema,
    maps: z.array(entrySchema).min(1).max(20),
  }).strict()).min(1).max(20),
}).strict().superRefine((bundle, ctx) => {
  const keys = bundle.folders.flatMap(folder => folder.maps.map(mapKey));
  if (keys.length > 20 || new Set(keys).size !== keys.length) {
    ctx.addIssue({ code: "custom", message: "Import up to 20 distinct source views at a time.", path: ["folders"] });
  }
  if (new Set(bundle.folders.map(folder => folderNameKey(folder.name))).size !== bundle.folders.length) {
    ctx.addIssue({ code: "custom", message: "The file lists the same folder more than once.", path: ["folders"] });
  }
});

export type AccountMapIdentity = z.infer<typeof accountMapIdentitySchema>;
export type AccountMapRevision = z.infer<typeof accountMapRevisionSchema>;
export type AccountMapBundle = z.infer<typeof accountMapBundleSchema>;
const mapKey = ({ source, view }: AccountMapIdentity) => `${source}/${view}`;
const hash = async (value: unknown) => Array.from(new Uint8Array(
  await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value))),
), byte => byte.toString(16).padStart(2, "0")).join("");

export class AccountMapConflict extends Error {}

export function parseAccountMapBundle(value: unknown) {
  const parsed = accountMapBundleSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue.path[0] === "format") throw new Error("Choose an Ostya AWS account-map JSON bundle.");
    throw new Error(issue.path.length ? `${issue.path.join(".")} · ${issue.message}` : issue.message);
  }
  return parsed.data;
}

export async function planAccountMapImport(
  bundle: AccountMapBundle,
  portfolio: { projects: Project[]; folders: PortfolioFolder[]; recycled?: Project[]; projectCount?: number },
) {
  const folders = [...portfolio.folders];
  const projects = [...portfolio.projects];
  const changed: Project[] = [];
  const result = { created: 0, revised: 0, unchanged: 0, foldersCreated: 0 };
  const existing = new Map(projects.flatMap(project => project.accountMap ? [[mapKey(project.accountMap), project] as const] : []));
  const recycled = new Set(portfolio.recycled?.flatMap(project => project.accountMap ? [mapKey(project.accountMap)] : []));
  for (const folder of bundle.folders) {
    for (const entry of folder.maps) {
      const { source, view, observedAt, region, graph, awsTopology, coverage, evidence } = entry;
      const key = mapKey(entry);
      if (recycled.has(key)) throw new AccountMapConflict(`Restore “${graph.title}” from the recycle bin before refreshing it.`);
      const prior = existing.get(key);
      const content = { region, graph, ...(awsTopology ? { awsTopology } : {}), coverage, evidence: [...evidence].sort((a, b) => a.edge - b.edge) };
      const sha256 = await hash(content);
      const latest = prior?.revisions.at(-1);
      if (latest) {
        const observed = Date.parse(observedAt);
        const captured = Date.parse(latest.createdAt);
        if (latest.accountMap?.sha256 === sha256 || prior?.revisions.some(r => Date.parse(r.createdAt) === observed && r.accountMap?.sha256 === sha256)) {
          result.unchanged++;
          continue;
        }
        if (observed <= captured) throw new AccountMapConflict(`“${graph.title}” already has a map from the same or a newer scan.`);
        if (prior!.revisions.length >= 100) throw new AccountMapConflict(`“${graph.title}” has reached the revision limit.`);
      }
      const revision: Revision = {
        id: crypto.randomUUID(),
        number: (latest?.number ?? 0) + 1,
        title: graph.title,
        createdAt: observedAt,
        architecture: { region, multiZone: false, cache: false, firewall: false },
        accountMap: { ...content, sha256 },
      };
      if (prior) {
        const next = { ...prior, region, revisions: [...prior.revisions, revision] };
        projects[projects.indexOf(prior)] = next;
        changed.push(next);
        result.revised++;
        continue;
      }
      let destination = folders.find(current => folderNameKey(current.name) === folderNameKey(folder.name));
      if (!destination) {
        destination = { id: crypto.randomUUID(), name: folder.name };
        folders.push(destination);
        result.foldersCreated++;
      }
      const next: Project = {
        id: crypto.randomUUID(), name: graph.title, description: graph.description,
        provider: "AWS", region, folderId: destination.id, messages: [],
        accountMap: { source, view }, revisions: [revision],
      };
      projects.push(next);
      changed.push(next);
      result.created++;
    }
  }
  if ((portfolio.projectCount ?? portfolio.projects.length + (portfolio.recycled?.length ?? 0)) + result.created > 100) {
    throw new AccountMapConflict("Your portfolio has reached the design limit.");
  }
  if (!portfolioFoldersSchema.safeParse(folders).success) throw new AccountMapConflict("Your portfolio has reached the folder limit.");
  return { folders, projects, changed, result };
}
