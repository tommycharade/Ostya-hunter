import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { getRealtimeCoverage } from "../_actions/realtime";

import { Coverage } from "./aws-coverage";

vi.mock("../_actions/realtime", () => ({ getRealtimeCoverage: vi.fn() }));

it("keeps unavailable and empty accounts distinct", async () => {
  vi.mocked(getRealtimeCoverage)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce([]);
  const view = render(await Coverage());
  expect(screen.getByRole("alert")).toHaveTextContent("unavailable");
  view.rerender(await Coverage());
  expect(screen.getByText(/No connected AWS/)).toBeInTheDocument();
});

it("shows unproved operations and recovery gaps without promoting a history lookup", async () => {
  vi.mocked(getRealtimeCoverage).mockResolvedValueOnce([
    {
      label: "Acme",
      state: "Degraded",
      team: "Cloud platform",
      revision: 2,
      refreshed: 1750000000,
      reasons: [],
      globals: [
        { service: "iam", required: 1, missing: 1, regions: ["us-east-1"] },
      ],
      regions: [
        {
          region: "us-east-1",
          state: "Degraded",
          required: 1,
          missing: [{ operation: "AttachRolePolicy", reason: "No proof" }],
          history: 1750000001,
          lag: 120,
          gap: [1750000000, 1750000001],
          reasons: ["Feed missing"],
        },
      ],
    },
  ]);
  render(await Coverage());
  expect(screen.getByText("IAM")).toBeInTheDocument();
  expect(screen.getByText(/0 of 1 operation/)).toBeInTheDocument();
  screen.getByText("us-east-1").click();
  expect(screen.getByText("AttachRolePolicy")).toBeVisible();
  expect(screen.getByText(/Unresolved interval/)).toBeVisible();
});

it("distinguishes release qualification from a missing queue signal", async () => {
  vi.mocked(getRealtimeCoverage).mockResolvedValueOnce([
    {
      label: "Atlas",
      state: "Degraded",
      entitled: true,
      team: "Cloud platform",
      revision: 3,
      refreshed: 1750000000,
      reasons: [],
      qualification: { release: "abc123", qualified: 1, required: 1 },
      globals: [
        {
          service: "iam",
          required: 1,
          missing: 0,
          regions: ["us-east-1"],
          feed: false,
        },
      ],
      regions: [
        {
          region: "us-east-1",
          state: "Degraded",
          required: 1,
          missing: [],
          history: null,
          lag: null,
          gap: null,
          probe_at: null,
          feed: false,
          reasons: ["Queue delivery probe missing or expired"],
        },
      ],
    },
  ]);
  render(await Coverage());
  expect(screen.getByText(/0 of 1 regional feeds verified/)).toBeVisible();
  expect(
    screen.getByText(/1 of 1 operation and region pairs qualified/),
  ).toBeVisible();
  expect(screen.getByText(/Waiting for complete coverage/)).toBeVisible();
  expect(screen.queryByText(/Delivery available/)).toBeNull();
});
