import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { getInbox } from "../_actions/inbox";
import { AlertBell } from "../_components/alert-bell";

import InboxPage from "./page";

vi.mock("../_actions/inbox", () => ({ getInbox: vi.fn() }));
vi.mock("../_components/mark-read", () => ({
  MarkRead: () => <button>Mark as read</button>,
}));
vi.mock("@/components/shadcn/content-layout", () => ({
  ContentLayout: ({
    title,
    children,
  }: {
    title: string;
    children: ReactNode;
  }) => <main aria-label={title}>{children}</main>,
}));

const props = { searchParams: Promise.resolve({}) };
const match = {
  id: "notice",
  attributes: {
    event: "scan/s-123",
    title: "London retention",
    inserted_at: "2026-12-12T00:00:00Z",
    read_at: null,
    email_status: "accepted",
    summary: {
      finding_count_total: 2,
      top_severity: "medium",
      counts_by_severity: { medium: 2 },
    },
  },
};
describe("Alert inbox", () => {
  it("shows accepted email and links to the exact failed scan", async () => {
    vi.mocked(getInbox).mockResolvedValueOnce({ data: [match] });
    render(await InboxPage(props));
    expect(screen.getByRole("main", { name: "Inbox" })).toBeVisible();
    expect(screen.getByText(/Email accepted/)).toBeVisible();
    expect(screen.getByText(/2 matching failures/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Mark as read" })).toBeVisible();
    const url = new URL(
      (
        screen.getByRole("link", {
          name: "View scan findings",
        }) as HTMLAnchorElement
      ).href,
    );
    expect(url.searchParams.get("filter[scan__in]")).toBe("s-123");
    expect(url.searchParams.get("filter[status__in]")).toBe("FAIL");
    expect(url.searchParams.get("filter[muted]")).toBe("false");
  });
  it("distinguishes simulation and removes the action once read", async () => {
    vi.mocked(getInbox).mockResolvedValueOnce({
      data: [
        {
          ...match,
          attributes: {
            ...match.attributes,
            email_status: "simulated",
            read_at: match.attributes.inserted_at,
          },
        },
      ],
    });
    render(await InboxPage(props));
    expect(screen.getByText(/SES test accepted/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Mark as read" })).toBeNull();
  });
  it("distinguishes an empty mailbox from a failed load", async () => {
    vi.mocked(getInbox)
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce(null);
    const page = render(await InboxPage(props));
    expect(screen.getByText("No notifications yet")).toBeVisible();
    page.rerender(await InboxPage(props));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load alerts",
    );
    expect(screen.queryByText("No notifications yet")).toBeNull();
  });
  it("labels the bell with the unread count across pages", async () => {
    vi.mocked(getInbox).mockResolvedValueOnce({
      data: [match],
      meta: { pagination: { count: 7, pages: 7 } },
    });
    render(await AlertBell());
    expect(
      screen.getByRole("link", { name: "Alert inbox, 7 unread" }),
    ).toHaveAttribute("href", "/alerts/inbox");
    expect(getInbox).toHaveBeenCalledWith(1, true);
  });
});
