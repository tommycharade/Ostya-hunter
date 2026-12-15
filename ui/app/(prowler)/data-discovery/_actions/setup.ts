"use server";

import { z } from "zod";

import { auth } from "@/auth.config";
import { requestAgent } from "@/lib/architecture/agent-request";

import {
  approval,
  consoleReview,
  inventoryPage,
  review,
  selection,
  type ChoiceOfScope,
} from "../_lib/setup";

async function current(scope: string) {
  const session = await auth();
  if (
    !session?.tenantId ||
    !session.userId ||
    session.error ||
    scope !== session.tenantId + ":" + session.userId
  )
    return null;
  return session.tenantId;
}

export async function connectSupabase(scope: string, binding: string) {
  try {
    if (!z.uuid().safeParse(binding).success || !(await current(scope)))
      return false;
    const response = await requestAgent("data-discovery", "POST", {
      data: {
        type: "discovery-sources",
        attributes: { binding, kind: "supabase" },
      },
    });
    return response.ok && !!(await current(scope));
  } catch {
    return false;
  }
}

export async function listInventory(
  scope: string,
  query: string,
  page: number,
) {
  try {
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 10000 ||
      typeof query !== "string" ||
      query.length > 100 ||
      !(await current(scope))
    )
      return null;
    const params = new URLSearchParams({
      "page[number]": String(page),
      "page[size]": "6",
      "filter[search]": query,
    });
    const result = await requestAgent("data-discovery/candidates?" + params);
    if (!result.ok || !(await current(scope))) return null;
    return inventoryPage.parse(await result.json());
  } catch {
    return null;
  }
}

async function post(
  scope: string,
  action:
    | "prepare"
    | "approve"
    | "disconnect"
    | `${string}/handoff`
    | `${string}/complete`,
  attributes: object,
) {
  const tenant = await current(scope);
  if (!tenant) return null;
  const result = await requestAgent("data-discovery/" + action, "POST", {
    data: { type: "discovery-sources", attributes },
  });
  if (!result.ok || !(await current(scope))) return null;
  const { data } = await result.json();
  return data?.id === tenant && data.type === "discovery-setup"
    ? data.attributes
    : null;
}

export async function prepareScope(scope: string, value: ChoiceOfScope) {
  try {
    return review.parse(await post(scope, "prepare", selection.parse(value)));
  } catch {
    return null;
  }
}

export async function approveScope(
  scope: string,
  value: z.infer<typeof approval>,
) {
  try {
    const response = await post(scope, "approve", approval.parse(value));
    return (
      response?.state === "approved" &&
      z.uuid().safeParse(response.source).success
    );
  } catch {
    return false;
  }
}

export async function disconnectSource(scope: string, source: string) {
  try {
    const response = await post(scope, "disconnect", {
      source: z.uuid().parse(source),
    });
    return response?.state === "revoking" && response.source === source;
  } catch {
    return false;
  }
}

export async function revisitScope(scope: string, source: string) {
  try {
    const tenant = await current(scope);
    if (!tenant || !z.uuid().safeParse(source).success) return null;
    const result = await requestAgent("data-discovery/" + source + "/approval");
    if (!result.ok || !(await current(scope))) return null;
    const { data } = await result.json();
    if (data?.id !== tenant || data?.type !== "discovery-setup") return null;
    return review.pick({ digest: true, template: true }).parse(data.attributes);
  } catch {
    return null;
  }
}

export async function beginHandoff(
  scope: string,
  source: string,
  runtime: string,
) {
  try {
    const id = z.uuid().parse(source);
    const review = consoleReview.parse(
      await post(scope, `${id}/handoff`, {
        key: crypto.randomUUID(),
        runtime: z.uuid().parse(runtime),
      }),
    );
    if (review.source !== source || review.runtime !== runtime) return null;
    return review;
  } catch {
    return null;
  }
}

export async function finishHandoff(
  scope: string,
  source: string,
  runtime: string,
  ticket: string,
  role: string,
) {
  try {
    const id = z.uuid().parse(source);
    const response = await post(scope, `${id}/complete`, {
      key: crypto.randomUUID(),
      ticket: z.string().min(1).max(4096).parse(ticket),
      role: z.string().trim().min(1).max(256).parse(role),
    });
    return (
      response?.state === "returned" &&
      response.source === source &&
      response.runtime === runtime
    );
  } catch {
    return false;
  }
}
