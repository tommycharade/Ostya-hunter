import { expect, it, vi } from "vitest";

import { requestAgent } from "@/lib/architecture/agent-request";

import { createCostComparison, listCostConnections } from "./cloud-cost";

vi.mock("@/lib/architecture/agent-request", () => ({ requestAgent: vi.fn() }));

it("never binds a conflicting question to another pending report", async () => {
  // Given a workspace with an ongoing comparison
  vi.mocked(requestAgent).mockResolvedValueOnce(
    Response.json({}, { status: 409 }),
  );
  // When a different comparison is requested
  const result = await createCostComparison({
    connection: "00000000-0000-4000-8000-000000000001",
    key: "00000000-0000-4000-8000-000000000002",
    baseline: "2026-10",
    comparison: "2026-11",
    metric: "UnblendedCost",
  });
  // Then the caller receives an actionable conflict without a history lookup
  expect(result.error).toMatch(/already running/);
  expect(requestAgent).toHaveBeenCalledTimes(1);
});

it("separates expired sessions from permission failures", async () => {
  vi.mocked(requestAgent).mockResolvedValueOnce(
    Response.json({}, { status: 401 }),
  );
  expect(await listCostConnections()).toBe("expired");
  vi.mocked(requestAgent).mockResolvedValueOnce(
    Response.json({}, { status: 403 }),
  );
  expect(await listCostConnections()).toBeNull();
});
it("requests a server-dated month to date window without sending client periods", async () => {
  vi.mocked(requestAgent).mockResolvedValueOnce(
    Response.json({}, { status: 401 }),
  );
  const connection = "00000000-0000-4000-8000-000000000001";
  const key = "00000000-0000-4000-8000-000000000002";
  const result = await createCostComparison({
    connection,
    key,
    metric: "UnblendedCost",
    baseline: "2026-11",
    comparison: "2026-12",
    monthToDate: true,
  });
  expect(requestAgent).toHaveBeenLastCalledWith(
    "agent-jobs",
    "POST",
    {
      data: {
        type: "agent-jobs",
        attributes: {
          agent_key: "cloud_cost_analyst",
          mode: "account_cost_comparison",
          scope: {
            connection_id: connection,
            period: "month_to_date",
            metric: "UnblendedCost",
          },
        },
      },
    },
    key,
  );
  expect(result.error).toMatch(/sign in/i);
});
