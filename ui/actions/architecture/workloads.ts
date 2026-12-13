"use server";

import { z } from "zod";

import { apiBaseUrl, getAuthHeaders } from "@/lib";
import {
  layoutSchema,
  workloadSchema,
  type Workload,
} from "@/lib/architecture/workload-map";

async function request(path: string, attributes?: object) {
  return fetch(apiBaseUrl + "/workloads" + path, {
    headers: await getAuthHeaders({ contentType: Boolean(attributes) }),
    cache: "no-store",
    ...(attributes
      ? {
          method: "POST",
          body: JSON.stringify({ data: { type: "workloads", attributes } }),
        }
      : {}),
  });
}
const list = z.object({
  data: z.array(workloadSchema),
  meta: z.object({
    workloads: z.object({
      issues: z.number(),
      possible: z.number(),
      unassessed: z.number(),
      pending: z.boolean().optional(),
    }),
  }),
  links: z.object({ next: z.string().nullish() }).optional(),
});
export async function deployedWorkloads(page = 1, resource?: string) {
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    (resource !== undefined && !z.uuid().safeParse(resource).success)
  )
    return null;
  const params = new URLSearchParams({
    "page[number]": String(page),
    "page[size]": "30",
  });
  if (resource) params.set("filter[resource]", resource);
  try {
    const res = await request("?" + params);
    if (!res.ok) return null;
    const result = list.parse(await res.json());
    return {
      rows: result.data,
      summary: result.meta.workloads,
      more: Boolean(result.links?.next),
    };
  } catch {
    return null;
  }
}
export async function matchingWorkloads(resource: string) {
  if (!z.uuid().safeParse(resource).success) return null;
  const rows: Workload[] = [];
  for (let page = 1; ; page++) {
    const batch = await deployedWorkloads(page, resource);
    if (!batch) return null;
    rows.push(...batch.rows);
    if (!batch.more) return rows;
  }
}
export async function workloadDetails(
  id: string,
  environment?: string,
  at?: string,
) {
  if (
    !z.uuid().safeParse(id).success ||
    (environment && !z.uuid().safeParse(environment).success) ||
    (at && !z.iso.datetime({ offset: true }).safeParse(at).success)
  )
    return null;
  const params = new URLSearchParams();
  if (environment) params.set("filter[environment]", environment);
  if (at) params.set("filter[at]", at);
  try {
    const response = await request("/" + id + "?" + params);
    if (!response.ok) return null;
    return workloadSchema.parse((await response.json()).data);
  } catch {
    return null;
  }
}
const edit = z.strictObject({
  key: z.uuid(),
  revision_id: z.string().regex(/^[0-9a-f]{64}$/),
  name: z.string().trim().min(1).max(100).optional(),
  action: z.enum([
    "confirm",
    "dismiss",
    "add",
    "remove",
    "rename",
    "rename_environment",
    "move",
    "new_environment",
    "merge",
    "share",
    "split",
  ]),
  selection: z.array(z.uuid()).max(12000),
  target: z.uuid().optional(),
  target_revision: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export async function applyMembership(id: string, input: unknown) {
  const result = edit.safeParse(input);
  if (!z.uuid().safeParse(id).success || !result.success)
    return { error: "Check the name and selected resources." };
  try {
    const response = await request("/" + id + "/edit", result.data);
    if (!response.ok)
      return {
        error:
          response.status === 409
            ? "This workload changed. Refresh and review the latest membership."
            : "Unable to apply this change. Check your selection and permissions.",
      };
    const row = z
      .object({
        id: z.uuid(),
        attributes: z.object({
          environments: z.array(z.object({ key: z.uuid() })).min(1),
        }),
      })
      .parse((await response.json()).data);
    return { id: row.id, environment: row.attributes.environments[0].key };
  } catch {
    return { error: "The workload could not be saved. Try again." };
  }
}
export async function workloadLayout(
  id: string,
  key: string,
  revision: string,
) {
  const attrs = edit
    .pick({ key: true, revision_id: true })
    .safeParse({ key, revision_id: revision });
  if (!attrs.success || !z.uuid().safeParse(id).success) return null;
  try {
    const response = await request("/" + id + "/layout", attrs.data);
    if (!response.ok) return null;
    return layoutSchema.parse((await response.json()).data.attributes.view);
  } catch {
    return null;
  }
}
const resource = z.object({
  key: z.uuid(),
  name: z.string(),
  account: z.string(),
  service: z.string(),
  region: z.string(),
});
export async function searchWorkloadResources(query: string, page = 1) {
  if (
    typeof query !== "string" ||
    query.length > 160 ||
    !Number.isSafeInteger(page) ||
    page < 1
  )
    return null;
  const params = new URLSearchParams({
    "filter[query]": query,
    "page[number]": String(page),
    "page[size]": "20",
  });
  try {
    const response = await request("/candidates?" + params);
    if (!response.ok) return null;
    return z
      .array(resource)
      .parse((await response.json()).data.attributes.environments);
  } catch {
    return null;
  }
}
