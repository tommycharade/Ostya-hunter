"use server";

import { z } from "zod";

import { apiBaseUrl, getAuthHeaders } from "@/lib";

const profile = z.object({
  id: z.string().uuid(),
  attributes: z.object({
    name: z.string(),
    cloud: z.enum(["aws", "azure"]),
    region: z.string(),
    compute: z.enum(["any", "serverless", "eks", "ecs", "aks"]),
    principles: z.array(z.string()),
    is_default: z.boolean(),
    version: z.number(),
  }),
});
export type ArchitectureProfile = z.infer<typeof profile>;

export async function listArchitectureProfiles(cloud?: "aws" | "azure") {
  const url = new URL(`${apiBaseUrl}/architecture-profiles`);
  if (cloud) url.searchParams.set("filter[cloud]", cloud);
  url.searchParams.set("page[size]", "50");
  try {
    const result = await fetch(url, {
      headers: await getAuthHeaders(),
      cache: "no-store",
    });
    if (!result.ok) return [];
    const { data } = await result.json();
    const parsed = z.array(profile).safeParse(data);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export async function saveArchitectureProfile(
  attributes: Omit<ArchitectureProfile["attributes"], "version">,
  id?: string,
) {
  if (id && !z.string().uuid().safeParse(id).success) return false;
  try {
    const result = await fetch(
      `${apiBaseUrl}/architecture-profiles${id ? `/${id}` : ""}`,
      {
        method: id ? "PATCH" : "POST",
        headers: await getAuthHeaders({ contentType: true }),
        body: JSON.stringify({
          data: {
            type: "architecture-profiles",
            ...(id ? { id } : {}),
            attributes,
          },
        }),
        cache: "no-store",
      },
    );
    return result.ok;
  } catch {
    return false;
  }
}
