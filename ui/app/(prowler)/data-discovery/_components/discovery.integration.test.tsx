import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { render } from "@/__tests__/render-browser";

import type { Source } from "../_lib/schema";

import { Discovery } from "./discovery";

vi.mock("@/app/(prowler)/data-discovery/_actions", () => ({
  change: vi.fn(),
  evidence: vi.fn(),
  register: vi.fn(),
  exportSources: vi.fn(),
}));

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => router,
}));

function previousSource(): Source {
  return {
    id: crypto.randomUUID(),
    attributes: {
      enabled: true,
      validated: true,
      scope: {
        kind: "s3",
        name: "fixture",
        account: "000000000001",
        processing: "000000000002",
        label: "Fixture",
        region: "eu-west-2",
        digest: "test",
        customer: "",
        selection: "Current",
        definition: "test",
        revision: 1,
      },
      overview: {
        asset: crypto.randomUUID(),
        provider: crypto.randomUUID(),
        alias: null,
        scheduled: null,
        issues: [],
        policies: [],
        truncated: false,
        latest: null,
        runs: [
          {
            id: crypto.randomUUID(),
            revision: null,
            stale: false,
            intent: "validate",
            state: "COMPLETED",
            coverage: "NONE",
            at: "2026-01-01T00:00:00Z",
            finished: "2026-01-01T00:00:01Z",
            context: {
              owner: "",
              application: "",
              exposure: "",
              association: "",
            },
            summary: { reason: "ACCESS_OK" },
          },
        ],
      },
    },
  };
}

describe("Data Discovery scan history", () => {
  it("does not claim there are no scans when the API is unavailable", async () => {
    const rows = [previousSource()];
    const screen = await render(
      <Discovery rows={rows} manage connect review />,
    );
    await expect.element(page.getByText(/Latest request/)).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Export" }))
      .toBeDisabled();
    await screen.rerender(
      <Discovery rows={null} manage connect review download />,
    );

    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Discovery data could not be loaded");
    expect(page.getByText("No scans yet").query()).toBeNull();
    await expect
      .element(page.getByRole("button", { name: "Export" }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "New scan" }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Refresh discovery" }))
      .toBeEnabled();
    await expect
      .element(page.getByText("Scan history unavailable"))
      .toBeVisible();
    const refresh = page.getByRole("button", { name: "Refresh discovery" });
    await refresh.click();
    await refresh.click();
    expect(router.refresh).toHaveBeenCalledTimes(2);
    await screen.rerender(
      <Discovery rows={rows} manage connect review download />,
    );
    await expect.element(page.getByText(/Latest request/)).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Export" }))
      .toBeEnabled();
    expect(page.getByRole("alert").query()).toBeNull();
  });

  it("shows empty history after a successful empty response", async () => {
    await render(<Discovery rows={[]} manage connect review />);

    await expect.element(page.getByText("No scans yet")).toBeVisible();
    expect(page.getByRole("alert").query()).toBeNull();
  });
});
