import type {CostLine} from "./cost-estimate.ts";

export function monitoringCoverageGap(product?:string):string|undefined {
  if(product === "AmazonCloudWatch")return "Only CloudWatch log ingestion is priced. Log storage/retention, custom metrics, alarms, dashboards and traces are not included. Confirm the monitoring scope and supply a monthly allowance covering all required dimensions, or explicitly confirm log-ingestion-only planning with those extras excluded.";
  if(product === "AzureLogAnalytics")return "Only Log Analytics log ingestion is priced. Additional retention, metrics, alerts and other monitoring features are not included. Confirm the monitoring scope and supply a monthly allowance covering all required dimensions, or explicitly confirm log-ingestion-only planning with those extras excluded.";
}

// Apply the current coverage rules when reading older immutable estimates too.
// A refresh must not be necessary to stop an ingestion-only meter claiming full
// monitoring coverage. Explicit controller-grounded choices remain respected.
export function effectiveCoverageGaps(line:Pick<CostLine,"product"|"status"|"confirmedCost"|"coverageGaps">):string[] {
  const gaps=line.coverageGaps||[];
  if(["external","shared","no-charge","allowance"].includes(line.status)||line.confirmedCost?.mode==="log-ingestion-only"||(line.confirmedCost?.mode==="monthly-allowance"&&line.confirmedCost.monthlyAmount!==null))return gaps;
  const gap=monitoringCoverageGap(line.product);
  return gap?[...new Set([...gaps,gap])]:gaps;
}
