import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode } from "react";
import { expect, it, vi } from "vitest";

import {
  createCostComparison,
  listCostComparisons,
} from "@/actions/architecture/cloud-cost";
import type { ThreatReviewContext } from "@/components/architecture/threat-review-drawer";
import type { CostJob } from "@/lib/architecture/cloud-cost";
import type { RemediationJob } from "@/lib/architecture/remediation";

import { AgentsWorkspace } from "./agents-workspace";

const route = vi.hoisted(() => ({ params: new URLSearchParams() }));

vi.mock("next/navigation", () => ({ useSearchParams: () => route.params }));
vi.mock(
  "@/app/(prowler)/lighthouse/_components/ai-elements/conversation",
  () => ({
    Conversation: ({ children }: { children: ReactNode }) => (
      <div>{children}</div>
    ),
    ConversationContent: ({ children }: { children: ReactNode }) => (
      <div>{children}</div>
    ),
    ConversationEmptyState: () => null,
    ConversationScrollButton: () => null,
  }),
);
vi.mock("@/actions/architecture/cloud-cost", () => ({
  createCostComparison: vi.fn(),
  readCostComparison: vi.fn(),
  listCostComparisons: vi.fn(),
}));
vi.mock("@/app/(prowler)/lighthouse/_components/chat/message-bubble", () => ({
  MessageBubble: () => null,
}));
vi.mock("./cloud-cost-drawer", () => ({
  CloudCostDrawer: ({
    open,
    initialJob,
  }: {
    open: boolean;
    initialJob?: { id: string };
  }) =>
    open ? (
      <div role="dialog" aria-label="Cloud Cost Analyst">
        {initialJob?.id}
      </div>
    ) : null,
}));
vi.mock("./remediation-drawer", () => ({
  RemediationDrawer: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="Remediation Engineer" /> : null,
}));
vi.mock("@/components/architecture/threat-review-drawer", () => ({
  ThreatReviewDrawer: ({
    context,
    open,
  }: {
    context: ThreatReviewContext;
    open: boolean;
  }) =>
    open ? (
      <div role="dialog" aria-label="Threat Modeller">
        {context.revision}
      </div>
    ) : null,
}));

const proposal = {
  id: "00000000-0000-4000-8000-000000000001",
  attributes: {
    agent_key: "remediation_engineer",
    state: "succeeded",
    phase: null,
    failure_code: "",
    inserted_at: "2026-12-12T11:00:00Z",
    result: null,
  },
} satisfies RemediationJob;

const reviewContext: ThreatReviewContext = {
  designs: [],
  design: "",
  revision: "",
  revisions: [],
  reviews: [],
  job: null,
};

it("switches from proposal to cited revision and back as the URL changes", () => {
  // Given a proposal opened from an authenticated saved link.
  const base = {
    preferenceScope: null,
    remediationInput: null,
    proposalHistory: [],
    canStartReview: true,
    reviewContext,
  };
  route.params = new URLSearchParams({ proposal: proposal.id });
  const { rerender } = render(
    <AgentsWorkspace {...base} proposal={proposal} />,
  );
  expect(
    screen.getByRole("dialog", { name: "Remediation Engineer" }),
  ).toBeVisible();

  // When the cited review navigation supplies the linked revision.
  route.params = new URLSearchParams({ review: "review-id" });
  rerender(
    <AgentsWorkspace
      {...base}
      reviewContext={{ ...reviewContext, revision: "cited-revision" }}
      openReview
      proposal={null}
    />,
  );

  // Then the review opens and the proposal drawer closes.
  expect(
    screen.getByRole("dialog", { name: "Threat Modeller" }),
  ).toHaveTextContent("cited-revision");
  expect(
    screen.queryByRole("dialog", { name: "Remediation Engineer" }),
  ).toBeNull();

  route.params = new URLSearchParams({ proposal: proposal.id });
  rerender(<AgentsWorkspace {...base} proposal={proposal} />);
  expect(
    screen.getByRole("dialog", { name: "Remediation Engineer" }),
  ).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "Threat Modeller" })).toBeNull();
});

const connected = {
  preferenceScope: null,
  remediationInput: null,
  proposal,
  proposalHistory: [proposal],
  canStartReview: true,
  reviewContext,
  costConnections: [
    {
      id: "00000000-0000-4000-8000-000000000003",
      type: "cost-connections" as const,
      attributes: { account: "000000000000", label: "Test account" },
    },
  ],
};

it("keeps the list to four toggles even with every shortcut available and respects disabled agents in chat", async () => {
  // Given a saved proposal, an available review and connected billing.
  route.params = new URLSearchParams({ cost: "" });
  const user = userEvent.setup();
  render(<AgentsWorkspace {...connected} />);
  const panel = within(
    screen.getByRole("region", { name: "Available agents" }),
  );
  expect(panel.getAllByRole("switch")).toHaveLength(4);
  expect(panel.queryByRole("button")).toBeNull();
  expect(panel.queryByRole("link")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();

  // When the analyst is disabled, it cannot be mentioned or receive a billing query.
  await user.click(panel.getByRole("switch", { name: "Cloud Cost Analyst" }));
  expect(panel.getByText("3 of 4 enabled")).toBeVisible();
  const message = screen.getByRole("textbox", { name: "Message" });
  await user.type(message, "@cloud-cost-analyst history");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(screen.getByText(/Enable Cloud Cost Analyst/)).toBeVisible();
  expect(listCostComparisons).not.toHaveBeenCalled();
  expect(createCostComparison).not.toHaveBeenCalled();
});

it.each([
  ["@threat-modeller review", "review", "Threat Modeller"],
  ["@remediation-engineer show my patch", "proposal", "Remediation Engineer"],
  ["@cloud-cost-analyst open comparison", "cost", "Cloud Cost Analyst"],
])("keeps the existing tool available from %s", async (text, key, title) => {
  // Given a linked proposal without a new remediation input.
  route.params = new URLSearchParams();
  window.history.replaceState(null, "", "/agents");
  const user = userEvent.setup();
  const view = render(<AgentsWorkspace {...connected} />);
  // When the user explicitly asks for the tool, the matching drawer opens.
  await user.type(screen.getByRole("textbox", { name: "Message" }), text);
  await user.click(screen.getByRole("button", { name: "Send" }));
  route.params = new URLSearchParams(window.location.search);
  expect(route.params.has(key)).toBe(true);
  view.rerender(<AgentsWorkspace {...connected} />);
  expect(screen.getByRole("dialog", { name: title })).toBeVisible();
  window.history.replaceState(null, "", "/");
});

it("lets the analyst clarify unsupported dates in chat without a new report", async () => {
  route.params = new URLSearchParams();
  const user = userEvent.setup();
  render(<AgentsWorkspace {...connected} />);
  await user.type(
    screen.getByRole("textbox", { name: "Message" }),
    "@cloud-cost-analyst What did we spend last week?",
  );
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(screen.getByText(/two closed months/)).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(createCostComparison).not.toHaveBeenCalled();
});

it("handles empty and unavailable history in chat", async () => {
  route.params = new URLSearchParams();
  vi.mocked(listCostComparisons)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(null);
  const user = userEvent.setup();
  render(<AgentsWorkspace {...connected} />);
  const message = screen.getByRole("textbox", { name: "Message" });
  await user.type(message, "Show my cost history{Enter}");
  expect(await screen.findByText(/no saved comparisons/i)).toBeVisible();
  await user.type(message, "@cloud-cost-analyst history{Enter}");
  expect(
    await screen.findByText(/couldn’t load saved comparisons/i),
  ).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(createCostComparison).not.toHaveBeenCalled();
});

it("answers the billing question in chat before opening the matching report", async () => {
  // Given a completed, reconciled comparison and one authorised billing connection
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-12T00:00:00Z"));
  route.params = new URLSearchParams();
  const connection = {
    id: "00000000-0000-4000-8000-000000000003",
    type: "cost-connections" as const,
    attributes: { label: "p1", account: "000000000000" },
  };
  const reportId = "00000000-0000-4000-8000-000000000004";
  const savedJob: CostJob = {
    id: reportId,
    type: "agent-jobs",
    attributes: {
      state: "succeeded",
      has_report: true,
      cost_connection_id: connection.id,
      agent_key: "cloud_cost_analyst",
      failure_code: "",
      inserted_at: "2026-12-12T00:00:00Z",
      result: {
        source: "AWS Cost Explorer GetCostAndUsage",
        metric: "UnblendedCost",
        currency: "USD",
        scope: {
          level: "account",
          account: "000000000000",
          resource_allocation: "unavailable",
        },
        periods: [
          {
            start: "2026-10-01",
            end_exclusive: "2026-11-01",
            total: "100.00",
            reconciled: true,
            estimated: false,
          },
          {
            start: "2026-11-01",
            end_exclusive: "2026-12-01",
            total: "112.90",
            reconciled: true,
            estimated: true,
          },
        ],
        services: [
          {
            service: "Compute",
            baseline: "80",
            comparison: "95",
            delta: "15",
          },
          {
            service: "Storage",
            baseline: "20",
            comparison: "17.90",
            delta: "-2.10",
          },
        ],
        delta: "12.90",
        analysis: { status: "deterministic", slots: [1, 2] },
      },
    },
  };
  vi.mocked(createCostComparison).mockResolvedValueOnce({ job: savedJob });
  const props = {
    preferenceScope: null,
    remediationInput: null,
    proposal: null,
    proposalHistory: [],
    costConnections: [connection],
  };
  const { rerender, unmount } = render(<AgentsWorkspace {...props} />);
  try {
    // When the user sends the question, there is no drawer or second submit
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
      target: {
        value: "Why did our AWS bill change from October to November 2026?",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/rose by 12.90 USD/)).toBeVisible();
    expect(screen.getByText("Compute")).toBeVisible();
    expect(screen.getByText("Storage")).toBeVisible();
    expect(screen.getByText(/AWS estimate/)).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(createCostComparison).toHaveBeenCalledWith({
      connection: connection.id,
      metric: "UnblendedCost",
      baseline: "2026-10",
      comparison: "2026-11",
      key: expect.any(String),
    });
    // Then details open exactly that comparison without launching another job
    fireEvent.click(screen.getByRole("button", { name: "View cost details" }));
    route.params = new URLSearchParams(window.location.search);
    expect(route.params.get("cost")).toBe(reportId);
    rerender(<AgentsWorkspace {...props} />);
    expect(
      screen.getByRole("dialog", { name: "Cloud Cost Analyst" }),
    ).toHaveTextContent(reportId);
    // A refreshed, saved URL renders the original comparison inline.
    unmount();
    // Review the saved report in chat without starting a new AWS job.
    route.params = new URLSearchParams();
    vi.mocked(listCostComparisons).mockResolvedValueOnce([savedJob]);
    const recalled = render(<AgentsWorkspace {...props} />);
    const user = userEvent.setup();
    await user.type(
      screen.getByRole("textbox", { name: "Message" }),
      "@cloud-cost-analyst show my saved comparisons{Enter}",
    );
    await user.click(
      await screen.findByRole("button", {
        name: /October 2026.*November 2026/,
      }),
    );
    expect(await screen.findByText(/rose by 12.90 USD/)).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    recalled.unmount();
    route.params = new URLSearchParams({ cost: reportId });
    const saved = render(<AgentsWorkspace {...props} costJob={savedJob} />);
    expect(screen.getByText(/rose by 12.90 USD/)).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View cost details" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(reportId);
    saved.unmount();
    const report = savedJob.attributes.result!;
    const mtd: CostJob = {
      ...savedJob,
      attributes: {
        ...savedJob.attributes,
        result: {
          ...report,
          period: "month_to_date",
          periods: [
            {
              ...report.periods[0],
              start: "2026-11-01",
              end_exclusive: "2026-11-13",
            },
            {
              ...report.periods[1],
              start: "2026-12-01",
              end_exclusive: "2026-12-13",
            },
          ],
        },
      },
    };
    const current = render(<AgentsWorkspace {...props} costJob={mtd} />);
    expect(
      screen.getByText(/1–12 December 2026 is estimated at/),
    ).toHaveTextContent("112.90 USD");
    expect(screen.queryByRole("dialog")).toBeNull();
    current.unmount();
    const credited: CostJob = {
      ...mtd,
      attributes: {
        ...mtd.attributes,
        result: {
          ...mtd.attributes.result!,
          periods: [
            mtd.attributes.result!.periods[0],
            { ...mtd.attributes.result!.periods[1], total: "-0.0000016265" },
          ],
          charges: {
            before_credits: "145.9273683755",
            credits: "-145.927370002",
          },
        },
      },
    };
    const credits = render(<AgentsWorkspace {...props} costJob={credited} />);
    expect(screen.getByText(/before credits/i)).toHaveTextContent("145.93 USD");
    expect(screen.getByText(/net credit of less than/i)).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    credits.unmount();
    render(
      <AgentsWorkspace {...props} costConnections={[]} costJob={savedJob} />,
    );
    expect(screen.queryByText(/12.90 USD/)).toBeNull();
    expect(screen.getByText(/saved comparison is unavailable/i)).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(createCostComparison).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    window.history.replaceState(null, "", "/");
  }
});
