"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/auth.config";
import { requestAgent } from "@/lib/architecture/agent-request";

import { accessSchema, rules, type Rules } from "../_lib/access";

export async function discoveryAccess() {
  const session = await auth();
  if (!session?.tenantId || !session.userId || session.error) return null;
  const scope = session.tenantId + ":" + session.userId;
  try {
    const response = await requestAgent("data-discovery/access");
    if (!response.ok) return { scope, access: null };
    const { data } = await response.json();
    if (data?.id !== session.tenantId) return null;
    return { scope, access: accessSchema.parse(data.attributes) };
  } catch {
    return { scope, access: null };
  }
}

export async function saveDiscoveryAccess(scope: string, value: Rules) {
  try {
    const session = await auth();
    if (
      !session?.tenantId ||
      !session.userId ||
      session.error ||
      scope !== session.tenantId + ":" + session.userId
    )
      return false;
    const response = await requestAgent("data-discovery/access", "POST", {
      data: { type: "discovery-sources", attributes: rules.parse(value) },
    });
    if (!response.ok) return false;
    revalidatePath("/data-discovery");
    return true;
  } catch {
    return false;
  }
}
