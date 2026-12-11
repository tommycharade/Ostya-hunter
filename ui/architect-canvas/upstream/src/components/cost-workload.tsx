import { FieldDescription, FieldGroup } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { workloadFields } from "../../shared/cost-workload";
import type { WorkloadKey } from "../../shared/cost-workload";
import type { CostAssumptions, CostEstimate, calculateCost } from "../../shared/cost-estimate";
import { QuantityField } from "./cost-quantity-field";

const primary: WorkloadKey[] = ["users", "requestsPerDay", "daysPerMonth"];
const format = (n: number) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 }).format(n);
export function CostWorkloadEditor({ estimate, assumptions, totals, onChange }: { estimate: CostEstimate; assumptions: CostAssumptions; totals: ReturnType<typeof calculateCost>; onChange: (value: CostAssumptions) => void }) {
  const values = totals.workload.values;
  const update = (key: WorkloadKey, value: number) => onChange({ ...assumptions, workload: { ...assumptions.workload, [key]: value } });
  const field = (key: WorkloadKey) => {
    const f = workloadFields[key], fact = key === "users" || key === "requestsPerDay" ? estimate.workload?.facts[key] : undefined;
    const edited = Object.hasOwn(assumptions.workload || {}, key);
    const confirmation = estimate.usageConfirmations?.find(item => item.key === `workload:${key}` && item.value === values[key]);
    const quote = edited ? undefined : confirmation?.sourceQuote || fact?.quote;
    return <div key={key} className="cost-workload-field">
      <QuantityField label={f.label} unit={f.unit} value={values[key]} onChange={v => update(key, v)} min={"min" in f ? f.min : 0} max={f.max} optional={key === "users" || key === "requestsPerDay"} hint={f.hint} />
      <FieldDescription>{edited ? "Your edit." : confirmation ? "Confirmed in your chat." : fact ? "From architecture chat." : "default" in f ? "Modelling assumption." : "Not found in this revision’s chat. Enter a value to include it."}{quote && <> Chat: “{quote}”</>}</FieldDescription>
    </div>;
  };
  const hasOverrides = Object.keys(assumptions.workload || {}).length > 0;
  return <section className="cost-workload" aria-labelledby="cost-workload-title">
    <div className="cost-workload-heading"><h3 id="cost-workload-title">Workload behind this estimate</h3>{hasOverrides && <Button variant="ghost" size="sm" onClick={() => { const { workload: _workload, ...rest } = assumptions; onChange(rest); }}>Reset workload edits</Button>}</div>
    <p className="cost-caption">Chat values are bound to design v{estimate.revisionNumber}. Change them for a what-if estimate; your diagram stays unchanged.</p>
    {!!estimate.workload?.warnings.length && <Alert><AlertTitle>Workload needs a check</AlertTitle><AlertDescription>{estimate.workload.warnings.join(" ")}</AlertDescription></Alert>}
    <FieldGroup className="cost-workload-inputs">{primary.map(field)}</FieldGroup>
    {totals.workload.monthlyRequests !== undefined && <p className="cost-workload-summary" aria-live="polite"><strong>{format(totals.workload.monthlyRequests)}</strong> workload requests/month · <strong>{format(totals.workload.api!)}</strong> API calls/month · <strong>{format(totals.workload.worker!)}</strong> notifications/month</p>}
    {values.requestsPerDay === undefined && <p className="cost-caption">Add daily workload requests to calculate traffic-based quantities. Until then, service quantities use labelled generic defaults.</p>}
    {values.requestsPerDay !== undefined && values.users === undefined && <p className="cost-caption">No user count is available. Additional browsing traffic is excluded until you enter one.</p>}
    <details className="cost-modelling"><summary>Modelling assumptions <span>Calls, compute, database and logs</span></summary><p className="cost-caption">These factors translate the workload into billable usage. They are starting assumptions, not facts from chat or measured telemetry. Unmapped services, attachments, hosting storage and bandwidth keep their own editable quantities.</p><FieldGroup className="cost-workload-models">{(Object.keys(workloadFields) as WorkloadKey[]).filter(k => !primary.includes(k)).map(field)}</FieldGroup></details>
  </section>;
}
