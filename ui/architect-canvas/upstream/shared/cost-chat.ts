import { z } from "zod";
import type { CostEstimate, CostLine } from "./cost-estimate.ts";

// These fields are written by the controller from explicit user chat, never by
// the design model. Binding to a cost-specific footprint prevents stale waivers.
export const costDecisionSchema = z.object({
  kind: z.enum(["private-connectivity", "monitoring", "service-allowance"]),
  nodeId: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  mode: z.enum(["existing-included", "log-ingestion-only", "monthly-allowance"]),
  monthlyAmount: z.number().finite().min(0).max(1e12).nullable(),
  sourceQuote: z.string().min(1).max(6000),
  scopeSha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export const costDecisionsSchema = z.array(costDecisionSchema).max(20);
export type CostDecision = z.infer<typeof costDecisionSchema>;
export function costChatPrompt(estimate: Pick<CostEstimate,"revisionNumber"|"provider">, line: Pick<CostLine,"label"|"reason"|"coverageGaps">) {
  return `Help me resolve missing cost details for “${line.label}” in ${estimate.provider} design v${estimate.revisionNumber}.\n\nThe estimate needs: ${[line.reason,...(line.coverageGaps || [])].filter(Boolean).join(" ")}\n\nAsk me the specific unanswered questions for this item before changing the design. For connectivity, clarify whether an existing connection already includes all cloud-side charges or a new connection is needed; for a new connection ask its technology and sizing. For monitoring, clarify log volume, retention, metrics and alerts. Use official rates for supported configurations; if a monthly allowance is needed, ask me to provide it in USD rather than inventing a price. After I answer, save the confirmed details in a new design revision and keep any remaining cost gaps visible. Preserve the cloud, region, mainframe connection constraints and architectural profile. This is design and cost planning only; do not generate Terraform or deploy resources.`;
}
