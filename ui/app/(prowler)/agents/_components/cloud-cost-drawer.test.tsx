import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import type { CostJob } from "@/lib/architecture/cloud-cost";

import { CloudCostDrawer } from "./cloud-cost-drawer";

vi.mock("@/actions/architecture/cloud-cost", () => ({
  createCostComparison: vi.fn(),
  readCostComparison: vi.fn(),
}));

const id = "e6fb86c2-0a10-483e-bf20-3136238818d1";
const job: CostJob = {
  id,
  type: "agent-jobs",
  attributes: {
    agent_key: "cloud_cost_analyst",
    state: "succeeded",
    cost_connection_id: id,
    inserted_at: "2026-12-12T11:00:00Z",
    failure_code: "",
    has_report: true,
    result: {
      source: "AWS Cost Explorer GetCostAndUsage",
      metric: "UnblendedCost",
      currency: "USD",
      scope: {
        level: "account",
        account: "123456789012",
        resource_allocation: "unavailable",
      },
      periods: [
        {
          start: "2026-10-01",
          end_exclusive: "2026-11-01",
          total: "1.125",
          estimated: false,
          reconciled: true,
        },
        {
          start: "2026-11-01",
          end_exclusive: "2026-12-01",
          total: "1.375",
          estimated: true,
          reconciled: true,
        },
      ],
      delta: "0.250",
      services: [
        { service: null, baseline: "0", comparison: "-0.125", delta: "-0.125" },
      ],
      analysis: { status: "deterministic", slots: [1] },
    },
  },
};

it("renders exact decimal credits, AWS estimates and a protected source link", () => {
  render(
    <CloudCostDrawer
      connections={[]}
      initialJob={job}
      history={[job]}
      open
      enabled
      onOpenChange={vi.fn()}
    />,
  );

  expect(
    screen.getByRole("dialog", { name: "Cloud Cost Analyst" }),
  ).toBeInTheDocument();
  expect(screen.getByText("AWS estimate")).toBeInTheDocument();
  expect(screen.getByText("0.25 USD")).toBeInTheDocument();
  const unallocated = screen
    .getByText("Unallocated", { exact: true })
    .closest("summary");
  expect(unallocated).toHaveTextContent("-0.125 USD");
  expect(unallocated?.parentElement?.tagName).toBe("DETAILS");
  expect(
    screen.getByRole("link", { name: "Download source evidence" }),
  ).toHaveAttribute("href", "/api/agents/jobs/" + id + "/artifact");
});

it("makes missing billing setup visible", () => {
  render(
    <CloudCostDrawer
      connections={[]}
      initialJob={null}
      history={[]}
      open
      enabled
      onOpenChange={vi.fn()}
    />,
  );
  expect(
    screen.getByText(
      /There is no AWS billing connection available for this workspace/,
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Providers" })).toHaveAttribute(
    "href",
    "/providers",
  );
  expect(screen.queryByRole("button", { name: "Compare costs" })).toBeNull();
});
