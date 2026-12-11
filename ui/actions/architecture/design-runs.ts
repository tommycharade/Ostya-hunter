"use server";

import { z } from "zod";

import { apiBaseUrl, getAuthHeaders } from "@/lib";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const run = z.object({
  id: z.string().regex(uuid),
  attributes: z.object({
    state: z.enum(["queued", "running", "ready", "failed", "cancelled"]),
    failure_code: z.string(),
    base_revision_id: z.string().regex(uuid),
    result_revision_id: z.string().regex(uuid).nullable(),
  }),
});
export type DesignRun = z.infer<typeof run>;

async function request(
  design: string,
  path: string,
  method: "GET" | "POST",
  data?: object,
) {
  if (!uuid.test(design)) return null;
  try {
    const response = await fetch(
      `${apiBaseUrl}/architecture-designs/${design}/runs${path}`,
      {
        method,
        headers: await getAuthHeaders({ contentType: Boolean(data) }),
        cache: "no-store",
        ...(data ? { body: JSON.stringify({ data }) } : {}),
      },
    );
    if (!response.ok) return null;
    const result = run.safeParse((await response.json()).data);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export async function startDesignRun(
  design: string,
  base: string,
  message: string,
  profile: string,
) {
  if (!uuid.test(base)) return null;
  return request(design, "", "POST", {
    type: "architecture-design-runs",
    attributes: { base_revision: base, message, profile_choice: profile },
  });
}

export async function readDesignRun(design: string, id: string) {
  return uuid.test(id) ? request(design, `/${id}`, "GET") : null;
}

export async function cancelDesignRun(design: string, id: string) {
  return uuid.test(id) ? request(design, `/${id}`, "POST") : null;
}
