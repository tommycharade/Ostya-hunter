import { z } from "zod";
import { workloadOverridesSchema, workloadUsage } from "./cost-workload.ts";
import type { CostWorkload, UsageFormula } from "./cost-workload.ts";
import type {CostUsageConfirmation} from "./cost-confirmations.ts";
import {effectiveCoverageGaps} from "./cost-coverage.ts";

const quantity = z.number().finite().min(0).max(1e12);
const key = z.string().regex(/^[a-z][a-z0-9_]{0,31}(?::[a-z_]+)?$/);
export const costAssumptionsSchema = z.object({
  quantities: z.record(key, quantity).refine(v => Object.keys(v).length <= 100),
  monthlyAllowances: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/), quantity).refine(v => Object.keys(v).length <= 20),
  workload: workloadOverridesSchema.optional(),
}).strict();
export type CostAssumptions = z.infer<typeof costAssumptionsSchema>;
export const emptyCostAssumptions = (): CostAssumptions => ({ quantities: {}, monthlyAllowances: {} });
export const revisionCostAssumptionsSchema = z.record(z.string().uuid(), costAssumptionsSchema).refine(v => Object.keys(v).length <= 100);
export type RateTier = { from: number; to: number | null; price: number };
export type CostMeter = {
  id: string; label: string; unit: string; defaultQuantity: number;
  billingUnit?: string; unitsPerBillingUnit?: number;
  usageFormula?: UsageFormula;
  tiers: RateTier[]; sku: string; effectiveAt: string; retrievedAt: string; sourceUrl: string;
};
export type CostLine = {
  nodeId: string; label: string; basis: string; status: "priced" | "unpriced" | "allowance" | "external" | "shared" | "no-charge";
  confirmedCost?: {mode:"existing-included"|"log-ingestion-only"|"monthly-allowance";monthlyAmount:number|null;sourceQuote:string};
  reason?: string; reasonCode?: string; product?: string; configuration?: Record<string,string>; evidence?: string; assumptions?: string[]; coverageGaps?: string[]; meters: CostMeter[];
};
export type CostEstimate = {
  enterpriseCosts?:ReturnType<typeof import("./enterprise.ts").enterpriseCostItems>;
  usageConfirmations?: CostUsageConfirmation[];
  version: "ostya-cost-v1"; projectId: string; revisionId: string; revisionNumber: number;
  designSha256: string; provider: "AWS" | "Azure"; region: string; currency: "USD";
  generatedAt: string; lines: CostLine[];
  workload?: CostWorkload;
  exclusions: string[];
};
export function meterCost(meter: CostMeter, amount: number): number {
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e12) throw new Error("Enter a valid non-negative usage quantity.");
  return meter.tiers.reduce((sum, t) => sum + Math.max(0, Math.min(amount, t.to ?? Infinity) - t.from) * t.price, 0);
}
export function calculateCost(estimate: CostEstimate, input: CostAssumptions) {
  const confirmedWorkload=Object.fromEntries((estimate.usageConfirmations||[]).filter(c=>c.key.startsWith("workload:")).map(c=>[c.key.slice(9),c.value]));
  const confirmedQuantities=Object.fromEntries((estimate.usageConfirmations||[]).filter(c=>!c.key.startsWith("workload:")).map(c=>[c.key,c.value]));
  const assumptions = costAssumptionsSchema.parse({...input,workload:{...confirmedWorkload,...input.workload},quantities:{...confirmedQuantities,...input.quantities}});
  const workload = workloadUsage(estimate.workload, assumptions.workload);
  const lines = estimate.lines.map(line => {
    const allowance = Object.hasOwn(assumptions.monthlyAllowances, line.nodeId) ? assumptions.monthlyAllowances[line.nodeId] : undefined;
    const appliedMeters = line.meters.map(meter => {
      const key = `${line.nodeId}:${meter.id}`, formula = meter.usageFormula ? workload.formulas[meter.usageFormula] : undefined;
      if (Object.hasOwn(assumptions.quantities, key)) return { id: meter.id, quantity: assumptions.quantities[key], source: "override" as const, explanation: "Your service quantity overrides the workload calculation." };
      if (formula?.quantity !== undefined && Number.isFinite(formula.quantity) && formula.quantity >= 0 && formula.quantity <= 1e12)
        return { id: meter.id, quantity: formula.quantity, source: "workload" as const, explanation: formula.explanation };
      return { id: meter.id, quantity: meter.defaultQuantity, source: "default" as const, explanation: formula ? "A required workload input is missing or the calculated quantity exceeds the supported limit. Review this generic quantity." : "Generic service default; not inferred from the workload. Review this quantity separately." };
    });
    const monthly = line.status === "external" || line.status === "shared" ? null
      : allowance !== undefined ? allowance
      : line.confirmedCost?.monthlyAmount !== null && line.confirmedCost?.monthlyAmount !== undefined ? line.confirmedCost.monthlyAmount
      : line.status === "no-charge" ? 0
      : line.status === "unpriced" ? null
      : line.meters.reduce((sum, meter, i) => sum + meterCost(meter, appliedMeters[i].quantity), 0);
    return { ...line, coverageGaps:effectiveCoverageGaps(line), appliedMeters, monthly, manual: allowance !== undefined && line.status !== "external" && line.status !== "shared" };
  });
  const expected = lines.reduce((sum, line) => sum + (line.monthly ?? 0), 0);
  const unpriced = lines.filter(line => line.status === "unpriced" && line.monthly === null).length;
  const priced = lines.filter(line => line.monthly !== null).length;
  const gaps = lines.filter(l => l.coverageGaps?.length && !l.manual).flatMap(l => l.coverageGaps!.map(reason => ({nodeId:l.nodeId,label:l.label,reason})));
  const generic = lines.filter(l=>!l.manual && l.confirmedCost?.monthlyAmount == null).flatMap(l => l.appliedMeters.filter(m => m.source === "default").map(m => ({nodeId:l.nodeId,meterId:m.id})));
  const sharedGaps=(estimate.enterpriseCosts||[]).filter(c=>c.state==="unresolved").map(c=>({nodeId:c.id,label:c.name,reason:c.reason}));
  gaps.push(...sharedGaps);
  const attributable=(estimate.enterpriseCosts||[]).reduce((sum,c)=>sum+(c.monthlyUsd||0),0);
  const subtotal = { expected:expected+attributable, low: (expected+attributable) * 0.75, high: (expected+attributable) * 1.25 };
  return { lines, workload, ...subtotal, subtotal, total: unpriced || gaps.length ? null : subtotal, unpriced, priced:priced+(estimate.enterpriseCosts||[]).filter(c=>c.state==="documented"&&c.allowance).length, gaps, generic, partial: unpriced > 0 || gaps.length > 0 };
}
