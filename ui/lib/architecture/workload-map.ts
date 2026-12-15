import { z } from "zod";

import type {
  CanvasResource,
  WorkloadCanvasPayload,
} from "@/architect-canvas/protocol";

import { deployedPageLimits } from "./deployed-planner";
import { discoveryColumns } from "./discovery-columns";

const membership = z.enum(["confirmed", "suggested"]);
const summary = z.object({
  key: z.uuid(),
  title: z.string(),
  reason: z.string(),
  confirmed: z.number(),
  suggested: z.number(),
  issues: z.number(),
  possible: z.number(),
  review: z.number(),
  unassessed: z.number(),
  uncertain: z.number(),
  partial: z.boolean(),
  editable: z.boolean(),
  revision: z.string().nullable(),
  updated: z.string(),
  match: membership.nullish(),
});
const node = z.object({
  key: z.uuid(),
  account: z.string(),
  resource: z.uuid().nullable(),
  name: z.string(),
  service: z.string(),
  region: z.string(),
  network: z
    .object({
      vpc: z.string().optional(),
      zone: z.string().optional(),
      subnets: z
        .array(z.object({ name: z.string(), zone: z.string().nullish() }))
        .optional(),
    })
    .optional(),
  kind: z.string(),
  membership,
  at: z.string(),
  scan: z.uuid().nullable(),
  discoverySource: z.uuid().optional(),
  discoveryAsset: z.uuid().optional(),
  review: z.string().nullable(),
  data: z.boolean(),
  uncertain: z.boolean().optional(),
  assessed: z.string().nullable(),
  securityGap: z.boolean(),
  findings: z.array(
    z.object({
      key: z.string(),
      id: z.uuid(),
      severity: z.string(),
      check: z.string(),
      title: z.string(),
      muted: z.boolean(),
      at: z.string(),
    }),
  ),
  inspections: z.array(
    z.object({
      source: z.uuid(),
      run: z.uuid(),
      categories: z.array(z.string()),
      columns: discoveryColumns.optional(),
      at: z.string(),
      state: z.string(),
      label: z.string(),
      selection: z.string(),
      previous: z.boolean(),
      coverage: z.string(),
      hours: z.number().nullish(),
      windowStart: z.number().nullish(),
      windowEnd: z.number().nullish(),
      stale: z.boolean(),
      selected: z.number(),
      rule: z.string().nullish(),
    }),
  ),
  other: z.array(
    z.object({
      app: z.uuid(),
      key: z.uuid(),
      name: z.string(),
      title: z.string(),
      status: membership,
    }),
  ),
});
export const layoutSchema = z.object({
  state: z.string(),
  direction: z.enum(["LR", "TB"]).optional(),
  order: z.array(z.string()).optional(),
  labels: z.record(z.string(), z.string()).optional(),
});
const view = summary.extend({
  discoveryRead: z.boolean().default(false),
  nodes: z.array(node),
  at: z.string().nullable(),
  history: z.array(z.object({ reason: z.string(), at: z.string() })),
  edges: z.array(
    z.object({
      source: z.uuid(),
      target: z.uuid(),
      kind: z.enum([
        "placement",
        "configuration",
        "request",
        "event",
        "observed",
        "failure",
      ]),
      label: z.string(),
    }),
  ),
  layout: layoutSchema.optional(),
});
export const workloadSchema = z
  .object({
    id: z.uuid(),
    type: z.literal("workloads"),
    attributes: z.object({
      name: z.string(),
      environments: z.array(summary),
      totals: z.object({ issues: z.number(), possible: z.number() }),
      view: view.optional(),
    }),
  })
  .transform(({ id, attributes }) => ({ id, ...attributes }));
export type Workload = z.infer<typeof workloadSchema>;
export type WorkloadView = z.infer<typeof view>;
export type WorkloadNode = z.infer<typeof node>;

export function memberships(rows: Workload[]) {
  return rows
    .flatMap(({ id, name, environments }) =>
      environments.filter((e) => e.match).map((e) => ({ id, name, ...e })),
    )
    .sort(
      (a, b) =>
        Number(a.match === "suggested") - Number(b.match === "suggested"),
    );
}
export function membershipState(count: number) {
  return count === 0 ? "unavailable" : count === 1 ? "open" : "choose";
}
export function revisionTimestamp(value: string) {
  const seconds = new Date(value).toISOString().slice(0, 19).replace("T", " ");
  // Date truncates the microseconds that can distinguish two scan publications.
  const fraction = value.match(/\.\d+/)?.[0] ?? "";
  return seconds + fraction + " UTC";
}

export function diagramLink(
  app: string,
  key: string,
  focus?: string,
  at?: string,
) {
  const params = new URLSearchParams({ environment: key });
  if (focus) params.set("focus", focus);
  if (at) params.set("at", at);
  return "/workloads/" + app + "?" + params.toString();
}

export function summarise(nodes: WorkloadNode[]) {
  const known = new Set<string>();
  const possible = new Set<string>();
  const categories = new Set<string>();
  const severity = ["critical", "high", "medium", "low", "informational"];
  let highest = severity.length,
    gaps = 0,
    unchecked = 0;
  for (const n of nodes) {
    for (const f of n.findings) {
      if (f.muted) continue;
      (n.membership === "confirmed" ? known : possible).add(f.key);
      const index = severity.indexOf(f.severity.toLowerCase());
      if (index >= 0) highest = Math.min(index, highest);
    }
    if (n.securityGap || n.uncertain) unchecked++;
    if (
      n.data &&
      (!n.inspections.length ||
        n.inspections.some(
          (r) => r.coverage !== "FULL" || r.stale || r.state !== "COMPLETED",
        ))
    )
      gaps++;
    for (const run of n.inspections)
      for (const category of run.categories)
        categories.add(category.replaceAll("_", " ").toLowerCase());
  }
  known.forEach((k) => possible.delete(k));
  return {
    confirmed: known.size,
    suggested: possible.size,
    categories: Array.from(categories)
      .sort()
      .map((s) =>
        s.startsWith("uk ")
          ? "UK " + s.slice(3)
          : s.charAt(0).toUpperCase() + s.slice(1),
      ),
    highest: severity[highest],
    gaps,
    unchecked,
  };
}

function bucket(n: WorkloadNode) {
  return "group:" + n.account + ":" + n.service;
}

export function workloadMap(
  view: WorkloadView,
  expanded: string[],
  focus: string | null,
  mode = "Overview",
) {
  const useGroups =
    view.nodes.length > deployedPageLimits.resources ||
    view.edges.length > deployedPageLimits.relationships;
  const groups = new Map<string, WorkloadNode[]>();
  const owners = new Map<string, string>();
  const open = new Set(expanded);
  const buckets = new Map<string, WorkloadNode[]>();
  for (const n of view.nodes) {
    const key = useGroups ? bucket(n) : n.key;
    const current = buckets.get(key) ?? [];
    current.push(n);
    buckets.set(key, current);
  }
  // Split large service groups into bounded pages. A focus link expands
  // only the path to the requested resource.
  function visit(key: string, members: WorkloadNode[]) {
    if (
      members.length > 1 &&
      (open.has(key) || members.some((n) => n.key === focus))
    ) {
      let step = 1;
      while (members.length > step * 24) step *= 24;
      for (let i = 0; i < members.length; i += step) {
        const subset = members.slice(i, i + step);
        visit(subset.length === 1 ? subset[0].key : key + "/" + i, subset);
      }
      return;
    }
    const owner =
      members.length === 1 && members[0].key === focus ? members[0].key : key;
    groups.set(owner, members);
    for (const n of members) owners.set(n.key, owner);
  }
  buckets.forEach((members, key) => visit(key, members));
  const order = new Map(view.layout?.order?.map((k, i) => [k, i]));
  const nodes = Array.from(groups, ([key, members]) => ({ key, members })).sort(
    (a, b) => (order.get(a.key) ?? Infinity) - (order.get(b.key) ?? Infinity),
  );
  const links: WorkloadCanvasPayload["links"] = [];
  const seen = new Set<string>();
  for (const edge of view.edges) {
    const source = owners.get(edge.source),
      target = owners.get(edge.target);
    if (!source || !target || source === target) continue;
    const id = [source, target, edge.kind].join("/");
    if (seen.has(id)) continue;
    seen.add(id);
    links.push({
      source,
      target,
      kind: edge.kind,
      label: view.layout?.labels?.[id] || edge.label || edge.kind,
    });
  }
  return {
    nodes,
    links,
    useGroups,
    resources: nodes.map(({ key, members }) =>
      canvasResource(key, members, view.discoveryRead ? mode : "Security"),
    ),
  };
}

function canvasResource(
  key: string,
  members: WorkloadNode[],
  mode: string,
): CanvasResource {
  const first = members[0];
  const group = members.length > 1;
  const signals = summarise(members);
  const count = signals.confirmed + signals.suggested;
  const shared =
    !group &&
    first.membership === "confirmed" &&
    first.other.some((o) => o.status === "confirmed");
  const suggested = members.some((n) => n.membership === "suggested");
  const caption = [
    !group && first.service.toUpperCase(),
    shared && "Shared",
    suggested && "Suggested",
    group && "Expand",
  ]
    .filter(Boolean)
    .join(" · ");
  let security = signals.unchecked ? "Checks incomplete" : "No failed checks";
  if (count) {
    const total =
      group && signals.suggested
        ? [
            signals.confirmed && signals.confirmed + " open",
            signals.suggested + " suggested",
          ]
            .filter(Boolean)
            .join(" + ")
        : count + " open";
    security =
      count === 1 && !group
        ? "1 " + (signals.highest ?? "open") + " finding"
        : [total, signals.highest].filter(Boolean).join(" · ");
    if (signals.unchecked) security += " · Checks incomplete";
  }
  let data = "",
    coverage = "";
  const stores = members.filter((n) => n.data);
  if (mode !== "Security" && stores.length) {
    const inspections = stores.flatMap((n) => n.inspections);
    data =
      signals.categories.join(", ") ||
      (inspections.some(
        (r) =>
          r.state === "COMPLETED" && !["NONE", "UNKNOWN"].includes(r.coverage),
      )
        ? "No matches in scope"
        : inspections.length
          ? "Inspection unavailable"
          : stores.every(
                (n) =>
                  !["logs", "s3", "cloudwatch", "supabase"].includes(n.service),
              )
            ? "Inspection unsupported"
            : "Data not scanned");
    if (signals.gaps)
      coverage = group
        ? signals.gaps + " coverage gaps"
        : inspections.some((r) => r.stale)
          ? "Incomplete or stale"
          : inspections[0]?.coverage === "SAMPLED"
            ? "Sampled coverage"
            : inspections.length
              ? "Incomplete or stale"
              : "Contents unknown";
  }
  // Never place an aggregate inside the first member's subnet or region.
  return {
    key,
    group,
    shared,
    suggested,
    caption,
    security: mode === "Data" ? "" : security,
    badge:
      mode !== "Data" && (count || signals.unchecked)
        ? {
            count,
            severity: signals.highest,
            incomplete: signals.unchecked > 0,
          }
        : undefined,
    hasMatches: Boolean(data) && signals.categories.length > 0,
    data,
    coverage,
    name: group
      ? first.service.toUpperCase() + " · " + members.length + " resources"
      : first.name,
    service: first.service,
    kind: group ? "group" : first.kind,
    account: first.account,
    region: members.every((n) => n.region === first.region) ? first.region : "",
    network: group ? undefined : first.network,
  };
}
