import { revalidatePath } from "next/cache";
import { beforeEach, expect, it, vi } from "vitest";

import { requestAgent } from "@/lib/architecture/agent-request";

import { getAgentPolicy, updateAgentPolicy } from "./actions";

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/auth.config", () => ({ auth }));
vi.mock("@/lib/architecture/agent-request", () => ({ requestAgent: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const owner = {
  tenantId: "a",
  userId: "owner",
  user: { permissions: { manage_account: true } },
};
const rule = {
  enabled: true,
  monthly_limit: 5,
  read_roles: [],
  run_roles: [],
  download_roles: [],
};
const agent = "remediation_engineer";
beforeEach(() => {
  vi.resetAllMocks();
  auth.mockResolvedValue(owner);
});

it.each([
  { ...owner, tenantId: "b" },
  { ...owner, userId: "new" },
  { ...owner, error: "RefreshAccessTokenError" },
  { ...owner, user: { permissions: { manage_account: false } } },
  null,
])(
  "refuses a stale or unauthorised form before sending the rule",
  async (session) => {
    auth.mockResolvedValue(session);
    expect(await updateAgentPolicy("a:owner", agent, rule)).toBe(false);
    expect(requestAgent).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);

it("discards settings returned under a different tenant ID", async () => {
  vi.mocked(requestAgent).mockResolvedValueOnce(
    Response.json({
      data: {
        id: "b",
        attributes: {
          roles: [],
          lifecycle: "active",
          monthly_used: 0,
          monthly_ceiling: 5,
          rules: {},
          used: {},
        },
      },
    }),
  );
  expect(await getAgentPolicy()).toBeNull();
  expect(requestAgent).toHaveBeenCalledTimes(1);
});

it("refuses unexpected grant fields and writes only the current organisation's rule", async () => {
  const injected = { ...rule, tenantId: "b" };
  expect(await updateAgentPolicy("a:owner", agent, injected)).toBe(false);
  expect(requestAgent).not.toHaveBeenCalled();
  vi.mocked(requestAgent).mockResolvedValueOnce(Response.json({}));
  expect(await updateAgentPolicy("a:owner", agent, rule)).toBe(true);
  expect(requestAgent).toHaveBeenCalledWith("agent-jobs/policy", "POST", {
    data: { type: "agent-jobs", attributes: { agent_key: agent, ...rule } },
  });
  expect(revalidatePath).toHaveBeenCalledWith("/agents");
});
