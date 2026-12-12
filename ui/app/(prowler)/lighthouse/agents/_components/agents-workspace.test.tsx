import { render, screen } from "@testing-library/react";
import { type ReactNode } from "react";
import { expect, it, vi } from "vitest";

import type { ThreatReviewContext } from "@/components/architecture/threat-review-drawer";
import type { RemediationJob } from "@/lib/architecture/remediation";

import { AgentsWorkspace } from "./agents-workspace";

const route = vi.hoisted(() => ({ params: new URLSearchParams() }));

vi.mock("next/navigation", () => ({ useSearchParams: () => route.params }));
vi.mock("../_lib/use-agent-settings", () => ({
  useAgentSettings: () => ({ disabled: [], setAgentEnabled: vi.fn() }),
}));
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
vi.mock("./agent-composer", () => ({ AgentComposer: () => null }));
vi.mock("./cloud-cost-drawer", () => ({
  CloudCostDrawer: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="Cloud Cost Analyst" /> : null,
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

it("opens the cost drawer and suggests a comparison when only billing is connected", () => {
  // Given an authorised account and a link to the cost drawer.
  route.params = new URLSearchParams({ cost: "" });

  // When the workspace opens without remediation or threat review inputs.
  render(
    <AgentsWorkspace
      preferenceScope={null}
      remediationInput={null}
      proposal={null}
      proposalHistory={[]}
      costConnections={[
        {
          id: "00000000-0000-4000-8000-000000000002",
          type: "cost-connections",
          attributes: { account: "000000000000", label: "Test account" },
        },
      ]}
    />,
  );

  // Then the prompt and the open drawer agree on the agent.
  expect(
    screen.getByText(
      "Mention Cloud Cost Analyst to compare AWS account costs.",
    ),
  ).toBeVisible();
  expect(
    screen.getByRole("dialog", { name: "Cloud Cost Analyst" }),
  ).toBeVisible();
});
