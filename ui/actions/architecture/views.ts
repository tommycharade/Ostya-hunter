"use server";

import { z } from "zod";

import { apiBaseUrl, getAuthHeaders } from "@/lib";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const resultSchema = z.object({
  plan: z.unknown(),
  model: z.string(),
  provider: z.string(),
  route: z.string(),
  plannerVersion: z.string(),
  rendererVersion: z.string(),
  contractHash: z.string(),
});
const jobSchema = z.object({
  id: z.string().regex(uuid),
  type: z.literal("architecture-view-jobs"),
  attributes: z.object({
    state: z.enum(["queued", "running", "ready", "failed", "cancelled"]),
    selection: z.object({
      resourceIds: z.array(z.string()),
      relationshipIds: z.array(z.string()),
    }),
    result: resultSchema.nullable(),
    latest_ready: z
      .object({ id: z.string().regex(uuid), result: resultSchema })
      .nullable(),
    failure_code: z.string(),
    updated_at: z.string(),
  }),
  relationships: z.object({
    snapshot: z.object({ data: z.object({ id: z.string().regex(uuid) }) }),
  }),
});

async function readJobResponse(response: Response) {
  if (!response.ok) return null;
  const { data } = await response.json();
  const parsed = jobSchema.safeParse(data);
  if (!parsed.success) return null;
  const { id, attributes, relationships } = parsed.data;
  const { latest_ready, failure_code, updated_at, ...detail } = attributes;
  return {
    id,
    ...detail,
    latestReady: latest_ready,
    failureCode: failure_code,
    updatedAt: updated_at,
    snapshot: relationships.snapshot.data.id,
  };
}

export type ArchitectureViewJob = NonNullable<
  Awaited<ReturnType<typeof readJobResponse>>
>;

export async function startArchitectureView(
  scanId: string,
  snapshotId: string,
  resourceIds: string[],
  relationshipIds: string[],
  regenerate: boolean,
) {
  if (!uuid.test(scanId) || !uuid.test(snapshotId)) return null;
  try {
    const response = await fetch(
      `${apiBaseUrl}/scans/${scanId}/architecture-views`,
      {
        method: "POST",
        headers: await getAuthHeaders({ contentType: true }),
        body: JSON.stringify({
          data: {
            type: "architecture-view-jobs",
            attributes: {
              snapshot_id: snapshotId,
              resource_ids: resourceIds,
              relationship_ids: relationshipIds,
              regenerate,
            },
          },
        }),
        cache: "no-store",
      },
    );
    return await readJobResponse(response);
  } catch {
    return null;
  }
}

async function requestJob(
  scanId: string,
  jobId: string,
  method: "GET" | "POST",
) {
  if (!uuid.test(scanId) || !uuid.test(jobId)) return null;
  try {
    const response = await fetch(
      `${apiBaseUrl}/scans/${scanId}/architecture-views/${jobId}`,
      {
        method,
        headers: await getAuthHeaders(),
        cache: "no-store",
      },
    );
    return await readJobResponse(response);
  } catch {
    return null;
  }
}

export async function readArchitectureView(scanId: string, jobId: string) {
  return requestJob(scanId, jobId, "GET");
}

export async function cancelArchitectureView(scanId: string, jobId: string) {
  return requestJob(scanId, jobId, "POST");
}
