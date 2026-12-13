import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { recoverRule } from "../../_actions/operations";
import type { Health } from "../../_types/operations";
import { RuleOperations } from "../rule-operations";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../_actions/operations", () => ({
  transferRule: vi.fn(),
  recoverRule: vi.fn(),
}));

const rule: Health = {
  name: "Storage",
  version: "2026-12-06T08:00:00Z",
  state: "missed",
  effective_since: "2026-12-06T08:00:00Z",
  last_evaluation: null,
  last_success: null,
  next_digest: null,
  missing_count: 1,
  missing: [{ event: "scan/sample", at: "2026-12-07T23:59:43Z" }],
  revisions: [],
  team_id: "operations",
  backup_id: "backup",
  provider_scope: ["one"],
  can_assign: true,
  teams: [{ id: "operations", name: "Operations" }],
  backups: [{ id: "backup", email: "backup@example.org" }],
  providers: [
    { id: "one", name: "Primary" },
    { id: "two", name: "Other" },
  ],
};

describe("Rule recovery and ownership", () => {
  it.each(["teams", "backups", "providers"] as const)(
    "disables transfer when the current choice disappears from %s",
    (field) => {
      // Given
      const view = render(<RuleOperations id="storage" rule={rule} />);
      const submit = screen.getByRole("button", { name: "Update ownership" });
      expect(submit).toBeEnabled();
      // When
      view.rerender(
        <RuleOperations
          id="storage"
          rule={{ ...rule, [field]: [], state: "degraded" }}
        />,
      );
      // Then
      expect(submit).toBeDisabled();
    },
  );
  it("keeps new providers outside an existing organisation grant", () => {
    // Given / When
    render(<RuleOperations id="storage" rule={rule} />);
    // Then
    expect(screen.getByRole("checkbox", { name: "Primary" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Other" })).toBeDisabled();
  });
  it("recovers only the UTC minute around an eligible event crossing midnight", async () => {
    // Given
    const user = userEvent.setup();
    vi.mocked(recoverRule).mockResolvedValue({ message: "Recovered" });
    render(
      <RuleOperations id="storage" rule={{ ...rule, can_assign: false }} />,
    );
    // When
    await user.click(
      screen.getByRole("button", { name: "Recover evaluations" }),
    );
    // Then
    expect(recoverRule).toHaveBeenCalledWith(
      "storage",
      rule.version,
      "2026-12-07T23:59:00Z",
      "2026-12-08T00:00:00Z",
    );
    expect(
      screen.queryByText("Organisation ownership"),
    ).not.toBeInTheDocument();
    expect(await screen.findByText("Recovered")).toBeVisible();
  });
});
