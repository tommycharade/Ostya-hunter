import { afterEach, describe, expect, it, vi } from "vitest";

describe("siteConfig", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    { mode: "open source", cloudEnabled: "false" },
    { mode: "cloud", cloudEnabled: "true" },
  ])("names the $mode application Ostya", async ({ cloudEnabled }) => {
    // Given
    vi.stubEnv("UI_CLOUD_ENABLED", cloudEnabled);

    // When
    const { siteConfig } = await import("./site");

    // Then
    expect(siteConfig.name).toBe("Ostya");
    expect(siteConfig.icon).toBe("/ostya.svg");
  });
});
