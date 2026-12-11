import { z } from "zod";

// These are modelling assumptions, not facts inferred from a diagram or a bill.
export const workloadFields = {
  users: { label: "Potential users", unit: "people", hint: "People with access; the active share below estimates daily users.", max: 1e9 },
  requestsPerDay: { label: "Workload requests per day", unit: "requests / day", hint: "Business requests or submissions, before converting them into API calls.", max: 1e9 },
  daysPerMonth: { label: "Days per month", unit: "days", hint: "Use working days if your daily volume applies only on working days.", default: 30, min: 1, max: 31 },
  activeUserPercent: { label: "Daily active users", unit: "% of potential users", hint: "Assumes all potential users are active each day until you change this.", default: 100, max: 100 },
  apiCallsPerRequest: { label: "API calls per workload request", unit: "calls", hint: "Submit, view and update: a modelling assumption, not a measured call count.", default: 3, max: 1e6 },
  browsingCallsPerUserPerDay: { label: "Additional browsing calls per active user", unit: "calls / day", hint: "Additional list and detail views, outside the calls per workload request.", default: 5, max: 1e6 },
  queueOperationsPerNotification: {label:"Queue operations per notification",unit:"operations",hint:"Send, receive and complete/delete; change for batching or retry behaviour.",default:3,max:1e6},
  notificationsPerRequest: { label: "Notifications per workload request", unit: "notifications", hint: "Worker executions; delivery retries and fan-out need an adjustment.", default: 1, max: 1e6 },
  apiDurationMs: { label: "API execution duration", unit: "ms", hint: "Assumed average billed duration, including any minimum billing duration.", default: 200, max: 9e5 },
  apiMemoryGb: { label: "API billed memory", unit: "GB", hint: "Review the real allocation and billing basis for the selected hosting plan.", default: .5, min: .001, max: 128 },
  workerDurationMs: { label: "Worker execution duration", unit: "ms", hint: "Assumed average billed duration per notification.", default: 500, max: 9e5 },
  workerMemoryGb: { label: "Worker billed memory", unit: "GB", hint: "Review the real allocation and billing basis for the worker hosting plan.", default: .5, min: .001, max: 128 },
  readsPerApiCall: { label: "Database reads per API call", unit: "reads", hint: "A modelling assumption for the main application database.", default: 2, max: 1e6 },
  writesPerRequest: { label: "Database writes per workload request", unit: "writes", hint: "Assumes a request record and one history record; retained storage assumes both are distinct records.", default: 2, max: 1e6 },
  readRu: { label: "Cosmos request units per read", unit: "RU", hint: "Illustrative NoSQL RU charge; query shape and item size change the real amount.", default: 5, max: 1e6 },
  writeRu: { label: "Cosmos request units per write", unit: "RU", hint: "Illustrative write charge; indexing and item size change the real amount.", default: 10, max: 1e6 },
  recordKb: { label: "Average database record size", unit: "KB (decimal)", hint: "DynamoDB uses rounded 1 KiB writes / 4 KiB strongly consistent reads; indexes and transactions are excluded.", default: 4, max: 400 },
  retentionMonths: { label: "Database retention", unit: "months", hint: "Steady-state retained records; attachments and backups are separate.", default: 12, max: 120 },
  logKbPerInvocation: { label: "Logs per function execution", unit: "KB (decimal)", hint: "Application log ingestion only; other telemetry and retention need separate quantities.", default: 2, max: 1e6 },
} as const;
export type WorkloadKey = keyof typeof workloadFields;
export const workloadOverridesSchema = z.object(Object.fromEntries(Object.entries(workloadFields).map(([key, f]) => [key, z.number().finite().min("min" in f ? f.min : 0).max(f.max).optional()])) as Record<WorkloadKey, z.ZodOptional<z.ZodNumber>>).strict();
export type WorkloadOverrides = Partial<Record<WorkloadKey, number>>;
export type WorkloadFact = { value: number; messageId: string; quote: string };
export type CostWorkload = { version: "ostya-workload-v1"; revisionId: string; historySha256: string | null; facts: Partial<Record<"users" | "requestsPerDay", WorkloadFact>>; warnings: string[] };
export type UsageFormula = "api_calls" | "worker_calls" | "api_compute" | "worker_compute" | "reads" | "writes" | "cosmos_ru" | "records_gb" | "queue_operations" | "logs_gb" | "monthly_users" | "table_reads" | "table_writes" | "flex_api_compute" | "flex_worker_compute";
export function workloadValues(workload: CostWorkload | undefined, overrides: WorkloadOverrides = {}) {
  return Object.fromEntries(Object.entries(workloadFields).map(([key, f]) => [key, overrides[key as WorkloadKey] ?? workload?.facts[key as "users" | "requestsPerDay"]?.value ?? ("default" in f ? f.default : undefined)])) as Record<WorkloadKey, number | undefined>;
}
export function workloadUsage(workload: CostWorkload | undefined, overrides: WorkloadOverrides = {}) {
  const v = workloadValues(workload, overrides);
  const requests = v.requestsPerDay === undefined ? undefined : v.requestsPerDay * v.daysPerMonth!;
  const browsing = v.users === undefined ? 0 : v.users * v.activeUserPercent! / 100 * v.browsingCallsPerUserPerDay! * v.daysPerMonth!;
  // A known user count alone cannot establish a complete API request volume.
  const api = requests === undefined ? undefined : requests * v.apiCallsPerRequest! + browsing;
  const worker = requests === undefined ? undefined : requests * v.notificationsPerRequest!;
  const reads = api === undefined ? undefined : api * v.readsPerApiCall!;
  const writes = requests === undefined ? undefined : requests * v.writesPerRequest!;
  return { values: v, monthlyRequests: requests, api, worker, reads, writes,
    formulas: {
      monthly_users: { quantity: v.users, explanation: "Potential users used as a conservative monthly active-user assumption; edit to match expected monthly activity." },
      table_reads: { quantity: reads, explanation: "API calls × reads per call; Azure Table operations do not use DynamoDB request-unit rounding." },
      table_writes: { quantity: writes, explanation: "Monthly workload requests × writes per request." },
      api_calls: { quantity: api, explanation: "Monthly workload requests × API calls per request + active users × additional daily browsing calls × days." },
      worker_calls: { quantity: worker, explanation: "Monthly workload requests × notifications per request; one execution per notification." },
      flex_api_compute: { quantity: api === undefined ? undefined : api * Math.ceil(Math.max(1000,v.apiDurationMs!) / 100) / 10 * v.apiMemoryGb!, explanation: "API executions × billed duration (Flex minimum 1 second, then rounded up to 100 ms) × memory in GB." },
      flex_worker_compute: { quantity: worker === undefined ? undefined : worker * Math.ceil(Math.max(1000,v.workerDurationMs!) / 100) / 10 * v.workerMemoryGb!, explanation: "Worker executions × billed duration (Flex minimum 1 second, then rounded up to 100 ms) × memory in GB." },
      api_compute: { quantity: api === undefined ? undefined : api * v.apiDurationMs! / 1000 * v.apiMemoryGb!, explanation: "API calls × average billed duration in seconds × billed memory in GB." },
      worker_compute: { quantity: worker === undefined ? undefined : worker * v.workerDurationMs! / 1000 * v.workerMemoryGb!, explanation: "Notifications × average billed worker duration in seconds × billed memory in GB." },
      reads: { quantity: reads === undefined ? undefined : reads * Math.max(1, Math.ceil(v.recordKb! * 1000 / 4096)), explanation: "API calls × reads per call × rounded 4 KiB strongly consistent read units. No index/transaction allowance." },
      writes: { quantity: writes === undefined ? undefined : writes * Math.max(1, Math.ceil(v.recordKb! * 1000 / 1024)), explanation: "Monthly workload requests × writes per request × rounded 1 KiB write units. No index/transaction allowance." },
      cosmos_ru: { quantity: reads === undefined || writes === undefined ? undefined : reads * v.readRu! + writes * v.writeRu!, explanation: "API reads × assumed RU/read + workload writes × assumed RU/write." },
      records_gb: { quantity: writes === undefined ? undefined : writes * v.recordKb! / 1e6 * v.retentionMonths!, explanation: "Monthly writes × average record KB ÷ 1,000,000 × retention months; assumes distinct retained records." },
      queue_operations: { quantity: worker === undefined ? undefined : worker * v.queueOperationsPerNotification!, explanation: "Notifications × confirmed or assumed queue operations per notification; review retries and batching." },
      logs_gb: { quantity: api === undefined || worker === undefined ? undefined : (api + worker) * v.logKbPerInvocation! / 1e6, explanation: "API + worker executions × assumed log KB per invocation ÷ 1,000,000. Other telemetry excluded." },
    } satisfies Record<UsageFormula, { quantity: number | undefined; explanation: string }>,
  };
}
