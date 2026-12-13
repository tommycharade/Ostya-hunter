"use server";

import { revalidatePath } from "next/cache";

import { apiBaseUrl, getAuthHeaders } from "@/lib";

interface Notice {
  id: string;
  attributes: {
    title: string;
    event: string;
    inserted_at: string;
    read_at: string | null;
    email_status: string;
    summary: {
      sources?: string[];
      finding_count_total: number;
      top_severity: string;
      counts_by_severity: Record<string, number>;
    };
  };
}
interface Inbox {
  data: Notice[];
  meta?: { pagination?: { count: number; pages: number } };
}
const base = `${apiBaseUrl}/alerts/inbox`;
export async function getInbox(
  page = 1,
  unread = false,
): Promise<Inbox | null> {
  const url = new URL(base);
  url.searchParams.set("page[number]", String(page));
  url.searchParams.set("page[size]", unread ? "1" : "20");
  if (unread) url.searchParams.set("filter[unread]", "true");
  const headers = await getAuthHeaders({ contentType: false });
  try {
    const response = await fetch(url, { headers, cache: "no-store" });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}
export async function markRead(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const headers = await getAuthHeaders({ contentType: true });
  try {
    const r = await fetch(`${base}/${id}/read`, {
      method: "POST",
      headers,
      cache: "no-store",
    });
    if (!r.ok) return false;
  } catch {
    return false;
  }
  revalidatePath("/alerts/inbox");
  return true;
}
