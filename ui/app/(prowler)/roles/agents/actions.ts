"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/auth.config";
import { requestAgent } from "@/lib/architecture/agent-request";

import {
  agentNames,
  type PolicyAgent,
  type Rule,
  ruleSchema,
  settingsSchema,
} from "./policy";

export async function getAgentPolicy() {
  try {
    const session = await auth();
    if (
      !session?.user?.permissions.manage_account ||
      session.error ||
      !session.tenantId ||
      !session.userId
    )
      return null;
    const response = await requestAgent("agent-jobs/policy");
    if (!response.ok) return null;
    const { data } = await response.json();
    if (data?.id !== session.tenantId) return null;
    return {
      scope: session.tenantId + ":" + session.userId,
      settings: settingsSchema.parse(data.attributes),
    };
  } catch {
    return null;
  }
}

export async function updateAgentPolicy(
  scope: string,
  agent: PolicyAgent,
  rule: Rule,
) {
  try {
    const session = await auth();
    if (
      !session?.user?.permissions.manage_account ||
      session.error ||
      !session.tenantId ||
      !session.userId ||
      scope !== session.tenantId + ":" + session.userId ||
      !Object.hasOwn(agentNames, agent)
    )
      return false;
    const response = await requestAgent("agent-jobs/policy", "POST", {
      data: {
        type: "agent-jobs",
        attributes: { agent_key: agent, ...ruleSchema.parse(rule) },
      },
    });
    if (!response.ok) return false;
    revalidatePath("/roles/agents");
    revalidatePath("/agents");
    return true;
  } catch {
    return false;
  }
}
