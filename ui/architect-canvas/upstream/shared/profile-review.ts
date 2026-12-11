import { z } from "zod";
import { PROFILE_COMPUTE_VERSION, profileComputeEvidence } from "./profile-compute.ts";
import type { ProfileComputeContext } from "./profile-compute.ts";
import { profilePrinciples, computePolicies } from "./architectural-profiles.ts";
import type { ArchitecturalProfile } from "./architectural-profiles.ts";

export const PRINCIPLE_DECISION_VERSION = 'ostya-principle-decisions-v1';
export const principleProvenanceSchema = z.object({contract:z.literal(PRINCIPLE_DECISION_VERSION),inputSha256:z.string().regex(/^[a-f0-9]{64}$/),sourceRevisionId:z.string().uuid(),originRevisionId:z.string().uuid(),originReportId:z.string().uuid(),originReviewedAt:z.iso.datetime(),model:z.string().nullable(),reused:z.boolean()}).strict();
export const reviewVerdictSchema = z.enum(["met", "conflict", "gap", "unreviewed"]);
export const reviewItemSchema = z.object({
  id: z.string().max(60), principle: z.string().max(1600), status: reviewVerdictSchema,
  method: z.enum(["graph", "ai", "pending"]), explanation: z.string().max(1800),
  evidence: z.array(z.object({ sourceId: z.string().max(100), quote: z.string().max(1000) }).strict()).max(8),
  nextStep: z.string().max(1200),
  assessment: principleProvenanceSchema.optional(),
}).strict();
export type ProfileReviewItem = z.infer<typeof reviewItemSchema>;
export type ReviewNode = ProfileComputeContext["nodes"][number];
export const profileReviewSchema = z.object({
  id: z.string().uuid(), inputSha256: z.string().regex(/^[a-f0-9]{64}$/),
  projectId: z.string().uuid(), revisionId: z.string().uuid(), revisionNumber: z.number().int().min(1),
  profileId: z.string().uuid(), profileVersion: z.number().int().min(1),
  reviewedAt: z.iso.datetime(), model: z.string().nullable(),
  items: z.array(reviewItemSchema).max(18),
}).strict();
export type ProfileReview = z.infer<typeof profileReviewSchema>;
export const aiProfileReviewSchema = z.object({ items: z.array(z.object({
  id: z.string().max(60), status: z.enum(["met", "conflict", "gap"]),
  explanation: z.string().trim().min(1).max(1800),
  evidence: z.array(z.object({ sourceId: z.string().max(100), quote: z.string().trim().min(1).max(1000) }).strict()).max(8),
  nextStep: z.string().trim().max(1200),
}).strict()).max(16) }).strict();
export type AIProfileReview = z.infer<typeof aiProfileReviewSchema>;

export function profileCriteria(profile: ArchitecturalProfile) {
  const effective = profilePrinciples(profile);
  let offset = 0;
  return [
    ...(profile.region ? [{ id: "region", principle: effective[offset++] }] : []),
    ...(profile.compute !== "any" ? [{ id: "compute", principle: effective[offset++] }] : []),
    ...profile.principles.map((principle, i) => ({ id: `custom_${i}`, principle })),
  ];
}
export function baselineProfileReview(profile: ArchitecturalProfile, context: { region: string } & ProfileComputeContext): ProfileReviewItem[] {
  return profileCriteria(profile).map(({ id, principle }) => {
    const item: ProfileReviewItem = { id, principle, status: "unreviewed", method: "pending", explanation: "Review the design evidence for this principle.", evidence: [], nextStep: "Run the principle review." };
    if (id === "region") {
      const normalise=(value:string)=>profile.provider === "Azure"?value.toLowerCase().replace(/\s/g,""):value.trim().toLowerCase();
      const matched = normalise(profile.region) === normalise(context.region);
      return { ...item, method: "graph", status: matched ? "met" : "conflict", explanation: `The saved design region is ${context.region}; the profile requires ${profile.region}. This checks the design’s regional target, not deployed resource locations.`, evidence: [{sourceId:"region",quote:context.region}], nextStep: matched ? "" : `Update the design to use ${profile.region}, or revise the profile.` };
    }
    if (id === "compute") {
      const rows=profileComputeEvidence(profile,context);
      const conflicts=rows.filter(r=>r.conflict),uncertain=rows.filter(r=>r.uncertain),found=rows.filter(r=>r.found);
      const nodes = conflicts.length ? conflicts : uncertain.length ? uncertain : found;
      const status = conflicts.length ? "conflict" : uncertain.length ? "gap" : found.length ? "met" : "gap";
      const names=(values:typeof rows)=>values.map(r=>r.node.label).join(", ");
      return { ...item, method: "graph", status, explanation: conflicts.length ? `${names(conflicts)} conflicts with ${computePolicies[profile.compute]} according to its saved service definition.` : uncertain.length ? `The service identity, hosting model or scope of ${names(uncertain)} is unclear or contradictory. Confirm compatibility with ${computePolicies[profile.compute]}.` : found.length ? `${names(found)} ${found.length === 1 ? "represents" : "represent"} the requested compute choice according to saved service definitions. No explicitly excluded compute service is shown.` : `${computePolicies[profile.compute]} is not identified in the saved service definitions. Confirm the workload and hosting model.`, evidence: nodes.map(r=>r.evidence).slice(0,8), nextStep: status === "met" ? "" : "Clarify the service definitions and compute requirement to document compatible hosting." };
    }
    return item;
  });
}
// Stable content binding invalidates a review even if an ID/version was reused.
export function reviewFingerprint(snapshot: unknown, profile: ArchitecturalProfile): string {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([,v])=>v !== undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)])) : value;
  return JSON.stringify(canonical({ snapshot, profile, contract: PROFILE_COMPUTE_VERSION,principles:PRINCIPLE_DECISION_VERSION }));
}
