import {regionFor} from "@/lib/demo";
import {useCostEstimate} from "@/lib/use-cost-estimate";
import { costChatPrompt } from "../../shared/cost-chat";
import { useMemo, useState } from "react";
import { MessageSquare, Calculator, ChevronRight, Download, RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { FieldGroup } from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import type { Project, Revision } from "@/lib/demo";
import { calculateCost, emptyCostAssumptions } from "../../shared/cost-estimate";
import type { CostAssumptions } from "../../shared/cost-estimate";
import { CostWorkloadEditor } from "./cost-workload";
import { QuantityField } from "./cost-quantity-field";

const rateMoney = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 10 }).format(value);
const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
export function CostEstimatePanel({ project, revision, assumptions, onChange, onResolve, canResolve = true }: {
  project: Project; revision: Revision; assumptions?: CostAssumptions; onChange: (value: CostAssumptions) => void; onResolve: (prompt:string)=>void; canResolve?:boolean;
}) {
  const [editingAllowances, setEditingAllowances] = useState<Set<string>>(() => new Set());
  const [open, setOpen] = useState(false);
  const quality=useCostEstimate(project,revision);
  const input=assumptions||emptyCostAssumptions();
  const design=revision.architecture.design;
  const region=regionFor(project,revision);
  const eligible=project.kind!=="agent"&&!design?.agent;
  const loading=!!design && !quality.estimate && quality.cost.state === "reviewing";
  const estimate=quality.estimate;
  const error=quality.priceError;
  const totals = useMemo(() => estimate ? calculateCost(estimate, input) : null, [estimate, input]);
  if (!eligible) return null;
  if (!design) return <div className="cost-empty"><Calculator aria-hidden="true" />Cost estimate available after your first generated design.</div>;
  const updateQuantity = (key: string, value: number) => onChange({ ...input, quantities: { ...input.quantities, [key]: value } });
  const resetQuantity = (key: string) => { const quantities = { ...input.quantities }; delete quantities[key]; onChange({ ...input, quantities }); };
  const updateAllowance = (nodeId: string, value?: number) => { const monthlyAllowances = { ...input.monthlyAllowances }; if (value === undefined) { delete monthlyAllowances[nodeId]; setEditingAllowances(previous => { const next = new Set(previous); next.delete(nodeId); return next; }); } else monthlyAllowances[nodeId] = value; onChange({ ...input, monthlyAllowances }); };
  const exportEstimate = () => {
    if (!estimate || !totals) return;
    const blob = new Blob([JSON.stringify({ ...estimate, assumptions: input, calculation: totals, coverage: totals.partial ? "incomplete" : "listed-meters", totalRange: totals.total, rangeBasis: totals.partial ? "priced-subtotal-only" : "listed-meters-and-allowances", rangePercent: 25 }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob), a = document.createElement("a"); a.href = url; a.download = `cost-estimate-v${revision.number}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const priceDates = estimate?.lines.flatMap(line => line.meters.map(m => Date.parse(m.retrievedAt))) || [];
  const range = totals?.partial ? "Total incomplete" : totals?.priced ? `${money(totals.low)} – ${money(totals.high)}` : "No priced services yet";
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><button type="button" className="cost-summary" aria-label={`Open monthly cost estimate for design v${revision.number}`}>
      <span className="cost-summary-label"><Calculator aria-hidden="true" /><span>Monthly cost <small>{totals?.partial ? "Add missing prices to estimate the total" : "USD · ±25%"}</small></span></span>
      <span className="cost-summary-value" aria-live="polite">{loading ? <Skeleton className="h-4 w-28" /> : error && !estimate ? "Estimate unavailable" : <><strong>{range}</strong>{totals?.partial && <Badge variant="outline" className="cost-partial">{totals.unpriced + totals.gaps.length} unresolved</Badge>}</>}<ChevronRight aria-hidden="true" /></span>
    </button></DialogTrigger>
      <DialogContent className="cost-dialog">
        <DialogHeader><DialogTitle>Cost estimate</DialogTitle><DialogDescription>{project.name} · design v{revision.number} · {project.provider} · {region}. Monthly planning costs in USD.</DialogDescription></DialogHeader>
        <div className="cost-dialog-body">
          {!!revision.architecture.enterprise?.dependencies.length&&<details className="ent-notice"><summary>Shared-platform costs are separate and unallocated</summary><p>The workload estimate includes documented attributable allowances only. Full provider bills are not added. View Shared capabilities for each pinned provider estimate, pricing date, assumptions and coverage gaps.</p>{estimate?.enterpriseCosts?.map(c=><p key={c.id}>{c.name}: {c.state==='unresolved'?c.reason:c.allowance?`${money(c.monthlyUsd||0)}/month user allowance`:'Explicit no-incremental-charge decision'}</p>)}</details>}
          {loading && <div role="status" className="cost-loading"><Skeleton className="h-20 w-full" /><p>Checking official regional prices…</p></div>}
          {quality.priceLoading&&estimate&&<p role="status">Refreshing official prices…</p>}
          {error && <Alert variant="destructive"><TriangleAlert aria-hidden="true" /><AlertTitle>{estimate?"Could not refresh prices":"Could not calculate this estimate"}</AlertTitle><AlertDescription>{error}{estimate&&" Showing the last successfully checked estimate."}</AlertDescription></Alert>}
          {!loading && totals && estimate && <>
            {totals.partial ? <div className="cost-subtotal" aria-label="Priced services subtotal"><span>Priced services and allowances only</span><strong>{totals.priced ? money(totals.expected) : "—"}<small> / month</small></strong><p>Total and ±25% range unavailable until all services have a pricing basis.</p></div> : <div className="cost-range" aria-label="Monthly price range">
              <div><span>Low <small>−25%</small></span><strong>{totals.priced ? money(totals.low) : "—"}</strong></div>
              <div className="cost-expected"><span>{totals.partial ? "Expected subtotal" : "Expected"}</span><strong>{totals.priced ? money(totals.expected) : "—"}</strong></div>
              <div><span>High <small>+25%</small></span><strong>{totals.priced ? money(totals.high) : "—"}</strong></div>
            </div>}
            {totals.partial && <Alert><TriangleAlert aria-hidden="true" /><AlertTitle>Estimate needs review · {totals.unpriced + totals.gaps.length} unresolved {totals.unpriced + totals.gaps.length === 1 ? "item" : "items"}</AlertTitle><AlertDescription>This subtotal cannot be used to compare total design costs. Review the unresolved service definitions and cost items below. Confirm their configuration or add a monthly allowance; refresh prices for temporary catalogue failures.</AlertDescription></Alert>}
            <p className="cost-caption">{priceDates.length ? `Official rates checked ${new Date(Math.min(...priceDates)).toLocaleString("en-GB")}. ` : "No official rates matched. "}Listed meters only; network, backups and other extras may be missing.</p>
            <p className="cost-caption">Workload and service quantities are editable below. {totals.partial ? "A total range becomes available after the missing service prices are supplied." : "The range is expected cost × 0.75 to × 1.25; actual charges can fall outside it."} Free tiers are not applied.</p>
            {totals.partial && <div className="cost-resolve-items"><h3>Resolve with the architect</h3><p className="cost-caption">Answer a few questions in chat, then the estimate updates with the saved design. Earlier versions stay unchanged.</p>{totals.lines.filter(line=>!line.manual && ((line.status === "unpriced" && !["source-unavailable","catalogue-limit","catalogue-mismatch"].includes(line.reasonCode || "")) || !!line.coverageGaps?.length)).map(line=><div key={line.nodeId} className="cost-resolve-item"><div><strong>{line.label}</strong><p className="cost-caption">{line.coverageGaps?.length ? line.coverageGaps.join(" ") : line.reason}</p></div><Button variant="outline" size="sm" disabled={!canResolve} onClick={()=>{setOpen(false);onResolve(costChatPrompt(estimate,line));}} aria-label={`Resolve ${line.label} in chat`}><MessageSquare data-icon="inline-start" aria-hidden="true" />Resolve in chat</Button></div>)}{!canResolve && <p className="cost-caption">Select the latest design and wait for the current response to finish before resolving cost details.</p>}</div>}
            {!!totals.gaps.length && <Alert><AlertTitle>Unresolved cost items</AlertTitle><AlertDescription><ul>{totals.gaps.map((gap,i)=><li key={`${gap.nodeId}-${i}`}><strong>{gap.label}:</strong> {gap.reason}</li>)}</ul></AlertDescription></Alert>}
            {!!totals.generic.length && <p className="cost-caption">{totals.generic.length} usage quantities use generic defaults. Review them before comparing budgets.</p>}
            <CostWorkloadEditor estimate={estimate} assumptions={input} totals={totals} onChange={onChange} />
            <div className="cost-breakdown-title"><h3>Service breakdown</h3><span>{totals.priced} priced · {totals.unpriced} unpriced</span></div>
            <div className="cost-lines">{totals.lines.map(line => <details key={line.nodeId} className="cost-line">
              <summary><span><strong>{line.label}</strong><small>{line.manual ? "Manual monthly allowance" : line.basis}</small></span><span>{line.monthly !== null ? money(line.monthly) : line.status === "external" ? "External" : line.status === "shared" ? "Shared meter" : "Unpriced"}<ChevronRight aria-hidden="true" /></span></summary>
              <div className="cost-line-body">
                {line.reason && <p>{line.reason}</p>}
                {line.confirmedCost && <><p className="cost-caption">Confirmed in your chat: “{line.confirmedCost.sourceQuote}”</p><Button variant="ghost" size="sm" disabled={!canResolve} onClick={()=>{setOpen(false);onResolve(costChatPrompt(estimate,line));}} aria-label={`Change ${line.label} cost details in chat`}>Change in chat</Button></>}
                {line.product && <p className="cost-caption">Matched product: {line.product}. Identified from this design’s service definition.</p>}
                {line.evidence && <details><summary>Service definition used</summary><p>{line.evidence}</p></details>}
                {line.assumptions?.map(text=><p key={text} className="cost-caption">{text}</p>)}
                {line.coverageGaps?.map(text=><p key={text} className="cost-caption">{text}</p>)}
                <FieldGroup className="cost-fields">{!line.manual && line.confirmedCost?.monthlyAmount == null && line.meters.map(meter => <div key={meter.id} className="cost-meter">
                  <QuantityField label={meter.label} unit={meter.unit} value={line.appliedMeters.find(m => m.id === meter.id)?.quantity} onChange={v => updateQuantity(`${line.nodeId}:${meter.id}`, v)} />
                  <p className="cost-caption">{line.appliedMeters.find(m => m.id === meter.id)?.source === "workload" ? "From workload. " : line.appliedMeters.find(m => m.id === meter.id)?.source === "override" ? "Your quantity. " : "Generic default. "}{line.appliedMeters.find(m => m.id === meter.id)?.explanation}</p>
                  {Object.hasOwn(input.quantities, `${line.nodeId}:${meter.id}`) && <Button variant="ghost" size="sm" onClick={() => resetQuantity(`${line.nodeId}:${meter.id}`)}>Use {meter.usageFormula ? "workload calculation" : "default quantity"}</Button>}
                  <p className="cost-rate">From {rateMoney(meter.tiers[0].price)} per {meter.unit}; volume tiers applied. <a href={meter.sourceUrl} target="_blank" rel="noreferrer">Official rate</a></p>
                  <p className="cost-source">SKU / meter {meter.sku}{meter.billingUnit ? ` · billing unit: ${meter.billingUnit}` : ""}<br />Effective {new Date(meter.effectiveAt).toLocaleDateString("en-GB")} · retrieved {new Date(meter.retrievedAt).toLocaleString("en-GB")}</p>
                </div>)}</FieldGroup>
                {line.status !== "external" && line.status !== "shared" && (line.status !== "no-charge" || !!line.coverageGaps?.length) && <>
                  {line.manual || editingAllowances.has(line.nodeId) ? <><QuantityField label="Monthly allowance" unit="USD / month" value={Object.hasOwn(input.monthlyAllowances, line.nodeId) ? input.monthlyAllowances[line.nodeId] : undefined} onChange={v => updateAllowance(line.nodeId, v)} /><Button variant="ghost" size="sm" onClick={() => updateAllowance(line.nodeId)}>{line.manual ? "Remove allowance" : "Cancel allowance"}</Button></> : <Button variant="outline" size="sm" onClick={() => setEditingAllowances(previous => new Set([...previous, line.nodeId]))}>Set a monthly allowance</Button>}
                  <p className="cost-caption">An allowance replaces this service’s listed meters; it is your input, not an official matched quote. Include any missing billable dimensions.</p>
                </>}
              </div>
            </details>)}</div>
            <Separator />
            <details className="cost-limits"><summary>Pricing coverage and assumptions</summary><ul>{estimate.exclusions.map(text => <li key={text}>{text}</li>)}</ul><p>Bound to design v{estimate.revisionNumber}. Earlier revisions use their own assumptions; changes do not edit your diagram. Rates are cached for up to six hours. Refresh prices bypasses the public rate cache. Service identity comes from the saved design text; icons do not affect pricing.</p><p className="cost-source">Design fingerprint: {estimate.designSha256}</p></details>
          </>}
        </div>
        <div className="cost-actions"><Button variant="outline" size="sm" onClick={() => void quality.refreshPrices()} disabled={quality.priceLoading}><RefreshCw data-icon="inline-start" aria-hidden="true" />Refresh prices</Button><Button variant="outline" size="sm" onClick={exportEstimate} disabled={!estimate || loading}><Download data-icon="inline-start" aria-hidden="true" />Export estimate</Button><Button size="sm" onClick={() => setOpen(false)}>Done</Button></div>
      </DialogContent>
  </Dialog>;
}
