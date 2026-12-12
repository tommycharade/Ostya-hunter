import { beforeEach, expect, it, vi } from "vitest";

import { requestAgent } from "@/lib/architecture/agent-request";

import { billingAccess } from "./billing-access";

vi.mock("@/lib/architecture/agent-request", () => ({ requestAgent: vi.fn() }));
const id = "00000000-0000-4000-8000-000000000001";
const token = "a".repeat(64);
beforeEach(() => {
  vi.clearAllMocks();
});
it("never submits malformed scopes or a missing verification version", async () => {
  await billingAccess("bad", "prepare");
  await billingAccess(id, "verify");
  await billingAccess(id, "disable", "bad");
  expect(requestAgent).not.toHaveBeenCalled();
});
it("accepts only the same provider and drops unexpected attributes", async () => {
  const respond = (provider: string) =>
    Response.json({
      data: {
        id: provider,
        type: "cost-onboarding",
        attributes: { state: "enabled", setup: token, raw: "private" },
      },
    });
  vi.mocked(requestAgent)
    .mockResolvedValueOnce(respond(id))
    .mockResolvedValueOnce(respond("different"));
  expect(await billingAccess(id, "verify", token)).toEqual({
    state: "enabled",
    setup: token,
  });
  expect(requestAgent).toHaveBeenCalledWith(
    "agent-jobs/cost-onboarding",
    "POST",
    {
      data: {
        type: "agent-jobs",
        attributes: { provider_id: id, operation: "verify", setup: token },
      },
    },
  );
  expect(await billingAccess(id, "status")).toEqual({ error: "unavailable" });
});
it.each([
  [403, "forbidden"],
  [404, "offline"],
  [409, "stale"],
  [500, "unavailable"],
] as const)("sanitises %i responses", async (status, error) => {
  vi.mocked(requestAgent).mockResolvedValueOnce(
    new Response("sensitive", { status }),
  );
  expect(await billingAccess(id, "prepare")).toEqual({ error });
});
