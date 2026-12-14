import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it, expect, vi } from "vitest";

import { updateIssue } from "../../_actions/operations";
import type { Detection } from "../../_types/operations";
import { DetectionTimeline } from "../detection-timeline";
vi.mock("../../_actions/operations", () => ({ updateIssue: vi.fn() }));
const item: Detection = {
  id: "issue",
  region: "eu-west-2",
  target: "arn:aws:s3:::bucket-alpha",
  control: "s3_bucket_level_public_access_block",
  version: "1",
  health: "Ready",
  opened: true,
  assigned: false,
  acknowledged: false,
  recheck: false,
  occurrence: 1,
  muted: false,
  can_manage: true,
  events: [
    {
      id: "scan",
      observed: "2026-12-13T10:12:00Z",
      arrived: "2026-12-13T10:22:00Z",
      matched: true,
      source: "scan",
      status: "FAIL",
      occurrence: 1,
      complete: true,
      decision: "confirmed",
      scan: "scan1",
      finding: "finding1",
      expired: false,
    },
  ],
};
it("preserves the exact finding and requires a mute reason", async () => {
  const user = userEvent.setup();
  render(
    <DetectionTimeline
      data={{ state: "available", issues: [item] }}
      id="notice"
    />,
  );
  expect(
    screen.getByRole("link", { name: /Finding finding1/ }),
  ).toHaveAttribute("href", "/findings/finding1");
  expect(
    screen.getByRole("link", { name: "View in Realtime" }),
  ).toHaveAttribute("href", "/realtime?notice=notice");
  const mute = screen.getByRole("button", { name: "Mute for one hour" });
  expect(mute).toBeDisabled();
  vi.mocked(updateIssue).mockResolvedValue(false);
  await user.type(screen.getByLabelText("Reason for muting"), "Investigating");
  await user.click(mute);
  expect(updateIssue).toHaveBeenCalledWith(
    "notice",
    "issue",
    "mute",
    "Investigating",
  );
  await waitFor(() => {
    expect(screen.getByRole("status")).toHaveTextContent("Update failed");
  });
});
it("keeps expired evidence local and hides administrative controls for readers", () => {
  render(
    <DetectionTimeline
      from={7}
      realtime
      id="notice"
      data={{
        state: "expired",
        issues: [
          {
            ...item,
            can_manage: false,
            events: [{ ...item.events[0], expired: true }],
          },
        ],
      }}
    />,
  );
  expect(
    screen.getByRole("link", { name: "View original alert" }),
  ).toHaveAttribute("href", "/alerts/inbox/notice?from=7");
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("link", { name: /Finding/ })).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("expired");
});
