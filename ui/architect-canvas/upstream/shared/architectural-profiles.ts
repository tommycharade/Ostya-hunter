import { z } from "zod";
import { profileComputeEvidence } from "./profile-compute.ts";
import type { ArchitectDesign } from "./architecture.ts";
import { builtInProfiles, isBuiltInProfile } from "./built-in-profiles.ts";

export const computePolicies = {
  any: "No compute preference", serverless: "Serverless functions", eks: "Amazon EKS", ecs: "Amazon ECS", aks: "Azure Kubernetes Service",
} as const;
export const architecturalProfileSchema = z.object({
  id: z.string().uuid(), name: z.string().trim().min(1, "Give this profile a name.").max(80),
  description: z.string().trim().max(500), provider: z.enum(["AWS", "Azure"]),
  region: z.string().trim().max(80), compute: z.enum(["any", "serverless", "eks", "ecs", "aks"]),
  principles: z.array(z.string().trim().min(1, "Write a principle or remove the empty row.").max(1000)).max(16),
  version: z.number().int().min(1), updatedAt: z.iso.datetime(),
}).strict().superRefine((p, ctx) => {
  if ((p.provider === "AWS" && p.compute === "aks") || (p.provider === "Azure" && ["eks", "ecs"].includes(p.compute)))
    ctx.addIssue({ code: "custom", path: ["compute"], message: "Choose compute for the profile’s cloud provider." });
  if (!p.region && p.compute === "any" && !p.principles.length)
    ctx.addIssue({ code: "custom", path: ["principles"], message: "Add a region, compute preference or at least one principle." });
  if (new Set(p.principles.map(s => s.toLocaleLowerCase())).size !== p.principles.length)
    ctx.addIssue({ code: "custom", path: ["principles"], message: "Remove duplicate principles." });
});
export type ArchitecturalProfile = z.infer<typeof architecturalProfileSchema>;
export const architecturalSettingsSchema = z.object({
  profiles: z.array(architecturalProfileSchema).max(20),
  defaults: z.object({ AWS: z.string().uuid().nullable(), Azure: z.string().uuid().nullable() }).strict(),
}).strict().superRefine((s, ctx) => {
  if (s.profiles.some(p=>isBuiltInProfile(p.id)))
    ctx.addIssue({code:"custom",message:"Built-in profiles are managed by Ostya. Make a custom copy to edit their principles."});
  if (new Set(s.profiles.map(p => p.id)).size !== s.profiles.length)
    ctx.addIssue({ code: "custom", message: "Profile IDs must be unique." });
  if (new Set(s.profiles.map(p => `${p.provider}:${p.name.toLocaleLowerCase()}`)).size !== s.profiles.length)
    ctx.addIssue({ code: "custom", message: "Use a different profile name for this cloud." });
  for (const provider of ["AWS", "Azure"] as const)
    if (s.defaults[provider] && ![...builtInProfiles(provider),...s.profiles].some(p => p.id === s.defaults[provider] && p.provider === provider))
      ctx.addIssue({ code: "custom", message: `Choose an available ${provider} default profile.` });
});
export type ArchitecturalSettings = z.infer<typeof architecturalSettingsSchema>;
export const emptyArchitecturalSettings = (): ArchitecturalSettings => ({ profiles: [], defaults: { AWS: null, Azure: null } });
export const validArchitecturalSettings = (value: unknown): value is ArchitecturalSettings => architecturalSettingsSchema.safeParse(value).success;
export const profileSelectionKey = (p: { architecturalProfileId?: string | null }) => p.architecturalProfileId === undefined ? "default" : p.architecturalProfileId === null ? "none" : p.architecturalProfileId;
export function availableArchitecturalProfiles(settings: ArchitecturalSettings, provider?: "AWS" | "Azure"):ArchitecturalProfile[] {
  return [...builtInProfiles(provider),...settings.profiles.filter(p=>(!provider || p.provider===provider) && !isBuiltInProfile(p.id))];
}
export function resolveArchitecturalProfile(settings: ArchitecturalSettings, project: { provider: "AWS" | "Azure"; architecturalProfileId?: string | null }) {
  const id = project.architecturalProfileId === undefined ? settings.defaults[project.provider] : project.architecturalProfileId;
  return availableArchitecturalProfiles(settings,project.provider).find(p => p.id === id) || null;
}
export function profilePrinciples(p: ArchitecturalProfile): string[] {
  return [
    ...(p.region ? [`Keep all regional resources and data in ${p.region}. Global edge services are allowed only when compatible with data-residency principles.`] : []),
    ...(p.compute === "any" ? [] : [p.compute === "serverless" ? "Use function-based serverless compute (AWS Lambda or Azure Functions); do not introduce virtual machines, ECS/Fargate services or provisioned container clusters." : `Use ${computePolicies[p.compute]} for container workloads${p.compute === "eks" ? "; use EKS instead of ECS" : ""}.`]),
    ...p.principles,
  ];
}
// Only explicit structured restrictions can be mechanically checked here.
// Free-form principles remain design instructions, not a compliance certificate.
export function checkProfileDesign(profile: ArchitecturalProfile, design: ArchitectDesign) {
  if(profile.compute === "any")return;
  const conflict = profileComputeEvidence(profile,{nodes:design.graph.nodes,services:design.services,customServiceBindings:design.customServiceBindings}).find(row=>row.conflict);
  if (conflict) throw new Error(`The proposed ${conflict.node.label} conflicts with “${profile.name}” (${computePolicies[profile.compute]}). Your diagram is unchanged. Ask for a compatible design or edit the profile.`);
}
export const principleSuggestions = [
  "Keep databases and object storage private; allow access only through approved application identities.",
  "Use managed identities and least privilege. Never store long-lived credentials in application code.",
  "Encrypt data in transit and at rest, and define who owns the encryption keys.",
  "Design for the loss of one availability zone; state recovery time and recovery point assumptions.",
  "Include centralised logs, metrics and alerts for critical request and data paths.",
  "Use queues for asynchronous workloads; define retries, idempotency and dead-letter handling.",
  "Prefer managed services and explain operational or cost tradeoffs before adding complexity.",
  "Minimise personal data, define retention and deletion, and keep data in the approved region.",
];
