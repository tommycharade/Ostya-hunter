import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("ProwlerBrand", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    { mode: "open source", cloudEnabled: "false" },
    { mode: "cloud", cloudEnabled: "true" },
  ])("renders the Ostya lockup in $mode mode", async ({ cloudEnabled }) => {
    // Given
    vi.stubEnv("UI_CLOUD_ENABLED", cloudEnabled);
    const { ProwlerBrand } = await import("./ProwlerIcons");

    // When
    render(<ProwlerBrand />);

    // Then
    const logo = screen.getByRole("img", { name: "Ostya" });
    expect(within(logo).getByAltText("")).toHaveAttribute("src", "/ostya.svg");
    expect(within(logo).getByText("Ostya")).toBeVisible();
  });
});
