import "server-only";

import { apiBaseUrl, getAuthHeaders } from "@/lib";

export async function requestAgent(
  path: string,
  method = "GET",
  body?: object,
  key?: string,
) {
  const headers = new Headers(
    await getAuthHeaders({ contentType: Boolean(body) }),
  );
  if (key) headers.set("Idempotency-Key", key);
  return fetch(`${apiBaseUrl}/${path}`, {
    method,
    headers,
    cache: "no-store",
    redirect: "error",
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
