import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BreadcrumbNavigation } from "./breadcrumb-navigation";

const navigationMock = vi.hoisted(() => ({
  pathname: "/findings",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => navigationMock.pathname,
  useSearchParams: () => new URLSearchParams(),
}));

describe("BreadcrumbNavigation", () => {
  afterEach(() => {
    navigationMock.pathname = "/findings";
  });

  it("renders the page icon next to a top-level title", () => {
    // Given / When
    render(
      <BreadcrumbNavigation
        mode="auto"
        title="Findings"
        icon={<svg data-testid="page-icon" />}
      />,
    );

    // Then
    expect(screen.getByTestId("page-icon")).toBeInTheDocument();
  });

  it("renders Agents as a top-level destination", () => {
    // Given
    navigationMock.pathname = "/lighthouse/agents";

    // When
    render(
      <BreadcrumbNavigation
        title="Agents"
        icon={<svg data-testid="agents-icon" />}
      />,
    );

    // Then
    expect(screen.getByRole("heading", { name: "Agents" })).toBeVisible();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByTestId("agents-icon")).toBeInTheDocument();
  });

  it("shows the bundled section icon only on the first breadcrumb", () => {
    // Given
    navigationMock.pathname = "/scans/config";

    // When
    const { container } = render(
      <BreadcrumbNavigation
        mode="auto"
        title="Configuration"
        icon={<svg data-testid="page-icon" />}
      />,
    );

    // Then
    expect(container.querySelector("svg.lucide-timer")).toBeInTheDocument();
    expect(screen.queryByTestId("page-icon")).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Configuration" }),
    ).toBeInTheDocument();
  });

  it("links back to Scans without exposing a nonexistent scan page", () => {
    navigationMock.pathname =
      "/scans/00000000-0000-4000-a000-000000000001/architecture";
    render(<BreadcrumbNavigation title="Architecture evidence" />);

    expect(screen.getByRole("link", { name: "Scans" })).toHaveAttribute(
      "href",
      "/scans",
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });
});
