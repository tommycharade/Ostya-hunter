import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { RealtimeDashboard } = vi.hoisted(() => ({
  RealtimeDashboard: vi.fn(() => null),
}));
vi.mock(
  "@/app/(prowler)/realtime/_components/dashboard/realtime-dashboard",
  () => ({ RealtimeDashboard }),
);
vi.mock(
  "@/app/(prowler)/realtime/_components/dashboard/realtime-dashboard-skeleton",
  () => ({ RealtimeDashboardSkeleton: () => null }),
);
vi.mock("@/components/shadcn/content-layout", () => ({
  ContentLayout: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/app/(prowler)/realtime/_components/aws-coverage", () => ({
  Coverage: () => <section data-testid="aws-coverage" />,
}));

import { getTimeline } from "../alerts/_actions/operations";

import RealtimePage from "./page";

describe("Realtime deployment availability", () => {
  it("renders the AWS coverage without the Realtime dashboard in Local Server", async () => {
    // Given
    vi.stubEnv("UI_CLOUD_ENABLED", "false");

    // When
    render(await RealtimePage({ searchParams: Promise.resolve({}) }));

    // Then
    expect(screen.getByTestId("aws-coverage")).toBeInTheDocument();
    expect(RealtimeDashboard).not.toHaveBeenCalled();
  });
});

vi.mock("../alerts/_actions/operations", () => ({ getTimeline: vi.fn() }));
vi.mock("../alerts/_components/detection-timeline", () => ({
  DetectionTimeline: ({ id }: { id: string }) => (
    <section aria-label="Evidenced issue">{id}</section>
  ),
}));

it("denies inaccessible notices without falling back to provider or demo data", async () => {
  vi.mocked(getTimeline).mockResolvedValue(null);
  render(
    await RealtimePage({
      searchParams: Promise.resolve({ notice: "inaccessible" }),
    }),
  );
  expect(screen.getByRole("alert")).toHaveTextContent("Detection unavailable");
  expect(screen.queryByTestId("aws-coverage")).toBeNull();
  expect(RealtimeDashboard).not.toHaveBeenCalled();
});
it("links directly to the authorised notice", async () => {
  vi.mocked(getTimeline).mockResolvedValue({ state: "available", issues: [] });
  render(
    await RealtimePage({
      searchParams: Promise.resolve({ notice: "permitted", from: "7" }),
    }),
  );
  expect(
    screen.getByRole("region", { name: "Evidenced issue" }),
  ).toHaveTextContent("permitted");
  expect(screen.getByRole("link", { name: "Back to inbox" })).toHaveAttribute(
    "href",
    "/alerts/inbox?page=7#notice-permitted",
  );
});
