"use server";

import { revalidatePath } from "next/cache";

import { apiBaseUrl, getAuthHeaders } from "@/lib";

import type { Health, Matches } from "../_types/operations";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function read<T>(path: string): Promise<T | null> {
  const headers = await getAuthHeaders({ contentType: false });
  try {
    const response = await fetch(apiBaseUrl + "/alerts/" + path, {
      headers,
      cache: "no-store",
    });
    if (!response.ok) return null;
    return (await response.json()).data.attributes;
  } catch {
    return null;
  }
}

export async function getHealth(id: string) {
  if (!uuid.test(id)) return null;
  return read<Health>(`rules/${id}/health`);
}

export async function getMatches(id: string, page: number) {
  if (!uuid.test(id) || !Number.isSafeInteger(page) || page < 1) return null;
  return read<Matches>(`inbox/${id}/matches?page[number]=${page}`);
}

async function submit(
  id: string,
  backfill: boolean,
  attributes: Record<string, unknown>,
) {
  if (!uuid.test(id)) return { error: "Invalid rule." };
  const headers = await getAuthHeaders({ contentType: true });
  try {
    const response = await fetch(
      apiBaseUrl + "/alerts/rules/" + id + (backfill ? "/backfill" : ""),
      {
        headers,
        method: backfill ? "POST" : "PATCH",
        cache: "no-store",
        body: JSON.stringify({
          data: {
            type: backfill ? "alert-backfills" : "alert-rules",
            ...(backfill ? {} : { id }),
            attributes,
          },
        }),
      },
    );
    if (!response.ok) {
      return {
        error:
          response.status === 400
            ? backfill
              ? "Refresh the rule and check the dates. Choose at most seven days within the last 30 days."
              : "Refresh the rule and check team membership, backup permissions and provider scope."
            : "Unable to update this rule. Check your access and try again.",
      };
    }
    const result = (await response.json()).data.attributes;
    revalidatePath("/alerts");
    revalidatePath("/alerts/" + id);
    return {
      message: backfill
        ? `Recovered ${result.recovered} ${result.recovered === 1 ? "evaluation" : "evaluations"}. Created ${result.created} inbox ${result.created === 1 ? "notification" : "notifications"}.`
        : "Organisation ownership saved.",
    };
  } catch {
    return { error: "Could not confirm the change. Refresh before retrying." };
  }
}

export async function transferRule(
  id: string,
  version: string,
  team: string,
  backup: string,
  providers: string[],
) {
  return submit(id, false, {
    version,
    team_id: team,
    backup_id: backup,
    provider_scope: providers,
  });
}

export async function recoverRule(
  id: string,
  version: string,
  start: string,
  end: string,
) {
  return submit(id, true, { version, start, end });
}

export async function getTimeline(id: string) {
  if (!uuid.test(id)) return null;
  return read<import("../_types/operations").Timeline>(`inbox/${id}/timeline`);
}
export async function updateIssue(
  id: string,
  issue: string,
  operation: string,
  reason?: string,
) {
  if (
    !uuid.test(id) ||
    !uuid.test(issue) ||
    !["mute", "unmute", "assign_to_me", "acknowledge"].includes(operation)
  )
    return false;
  const attributes = {
    issue,
    operation,
    ...(operation === "mute"
      ? { reason, expires_at: new Date(Date.now() + 3600000).toISOString() }
      : {}),
  };
  const headers = await getAuthHeaders({ contentType: true });
  try {
    const response = await fetch(apiBaseUrl + `/alerts/inbox/${id}/operate`, {
      method: "POST",
      headers,
      cache: "no-store",
      body: JSON.stringify({ data: { type: "monitor-actions", attributes } }),
    });
    if (!response.ok) return false;
    revalidatePath("/alerts/inbox/" + id);
    revalidatePath("/realtime");
    return true;
  } catch {
    return false;
  }
}
