"use server";

import { z } from "zod";

import { apiBaseUrl, getAuthHeaders } from "@/lib";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const step = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  action: z.string(),
  at: z.iso.datetime({ offset: true }),
  durationMs: z.number().int().nonnegative(),
});
const wire = z.object({
  id: z.string().regex(uuid),
  type: z.literal("architecture-observations"),
  attributes: z.object({
    snapshot_id: z.string().regex(uuid),
    selection: z.object({ resourceIds: z.array(z.string()).max(20) }),
    state: z.enum(["queued", "running", "ready", "failed", "cancelled"]),
    region: z.string(),
    window_start: z.iso.datetime({ offset: true }),
    window_end: z.iso.datetime({ offset: true }),
    result: z
      .object({
        status: z.enum([
          "observed",
          "unresolved",
          "empty",
          "denied",
          "unavailable",
          "no-supported-anchor",
          "timeout",
        ]),
        anchor: z
          .object({
            resourceId: z.string(),
            tracingMode: z.enum(["active", "pass-through", "unknown"]),
          })
          .optional(),
        samples: z.number().int().nonnegative().optional(),
        unresolved: z.number().int().nonnegative().optional(),
        matchedResources: z.array(z.string()).max(20).optional(),
        partial: z.boolean().optional(),
        sequences: z.array(z.array(step).max(30)).max(3).optional(),
      })
      .nullable(),
  }),
});

export type ArchitectureObservation = z.infer<typeof wire>;

async function request(scan: string, id?: string, attributes?: object) {
  if (!uuid.test(scan) || (id && !uuid.test(id))) return null;
  try {
    const path = `${apiBaseUrl}/scans/${scan}/architecture-observations${id ? `/${id}` : ""}`;
    const response = await fetch(path, {
      method: attributes ? "POST" : "GET",
      headers: await getAuthHeaders({ contentType: Boolean(attributes) }),
      body: attributes
        ? JSON.stringify({
            data: { type: "architecture-observations", attributes },
          })
        : undefined,
      cache: "no-store",
    });
    if (!response.ok) return null;
    const { data } = await response.json();
    const parsed = wire.safeParse(data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function startObservation(
  scan: string,
  snapshot: string,
  resources: string[],
  region: string,
  minutes: number,
) {
  if (!uuid.test(snapshot)) return null;
  return request(scan, undefined, {
    snapshot_id: snapshot,
    resource_ids: resources,
    region,
    minutes,
  });
}

export async function readObservation(scan: string, id: string) {
  return request(scan, id);
}
