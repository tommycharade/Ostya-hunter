import { costAssumptionsSchema } from "./cost-estimate.ts";
import { z } from "zod";
import { designSnapshotSchema } from "./design-snapshot.ts";
import {
  enterpriseId,
  organisationSchema,
  organisationalUnitSchema,
  enterpriseAccountSchema,
  enterpriseRuleSchema,
  capabilityDraftSchema,
  enterpriseAssociationSchema,
  consumerDecisionSchema,
  enterpriseExceptionSchema,
} from "./enterprise.ts";
const revisionOperationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("associate"),
      association: enterpriseAssociationSchema,
    })
    .strict(),
  z.object({ kind: z.literal("refresh") }).strict(),
  z.object({ kind: z.literal("detach") }).strict(),
  z
    .object({
      kind: z.literal("adopt"),
      capabilityId: enterpriseId,
      publicationVersion: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("decision"),
      capabilityId: enterpriseId,
      decisions: z.array(consumerDecisionSchema).min(1).max(30),
    })
    .strict(),
  z
    .object({
      kind: z.literal("exception"),
      capabilityId: enterpriseId,
      exception: enterpriseExceptionSchema.omit({
        actor: true,
        contextId: true,
      }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("cost"),
      capabilityId: enterpriseId,
      decision: z
        .object({
          kind: z.enum(["no-incremental-charge", "monthly-allowance"]),
          monthlyUsd: z.number().finite().min(0).max(1e12),
          reason: z.string().trim().min(1).max(4000),
          owner: z.string().trim().min(1).max(120),
          evidence: consumerDecisionSchema.shape.evidence,
        })
        .strict(),
    })
    .strict(),
  z
    .object({ kind: z.literal("clear-exception"), capabilityId: enterpriseId })
    .strict(),
]);
export const enterpriseProjectRequestSchema = z
  .object({
    requestId: enterpriseId,
    expectedCatalogVersion: z.number().int().nonnegative(),
    revisionId: enterpriseId,
    operation: revisionOperationSchema,
    snapshot: designSnapshotSchema.optional(),
  })
  .strict();
export const enterpriseMutationSchema = z
  .object({
    requestId: enterpriseId,
    expectedVersion: z.number().int().nonnegative(),
    operation: z.discriminatedUnion("kind", [
      z
        .object({ kind: z.literal("organisation"), value: organisationSchema })
        .strict(),
      z
        .object({ kind: z.literal("ou"), value: organisationalUnitSchema })
        .strict(),
      z
        .object({ kind: z.literal("account"), value: enterpriseAccountSchema })
        .strict(),
      z
        .object({ kind: z.literal("rule"), value: enterpriseRuleSchema })
        .strict(),
      z
        .object({ kind: z.literal("draft"), value: capabilityDraftSchema })
        .strict(),
      z
        .object({
          kind: z.literal("publish"),
          draftId: enterpriseId,
          draftVersion: z.number().int().positive(),
          confirmed: z.literal(true),
        })
        .strict(),
      z
        .object({ kind: z.literal("withdraw"), capabilityId: enterpriseId })
        .strict(),
      z
        .object({
          kind: z.literal("import"),
          previewHash: z.string().regex(/^[a-f0-9]{64}$/),
          text: z.string().max(2000000),
          confirmed: z.literal(true),
        })
        .strict(),
    ]),
    sourceCostAssumptions: costAssumptionsSchema.optional(),
    snapshot: designSnapshotSchema.optional(),
  })
  .strict();
export type EnterpriseMutation = z.infer<typeof enterpriseMutationSchema>;

// Public field feedback, without echoing submitted values or browser snapshots.
export function enterpriseValidationMessage(error: z.ZodError) {
  return error.issues
    .slice(0, 3)
    .map(
      (issue) => `${issue.path.join(" → ") || "Inventory"}: ${issue.message}`,
    )
    .join(". ");
}
