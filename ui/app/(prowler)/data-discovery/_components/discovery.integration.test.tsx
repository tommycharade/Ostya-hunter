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
  it("shows matched rows per Supabase column without showing raw values", async () => {
    const row = previousSource();
    const a = row.attributes;
    a.scope = {
      ...a.scope,
      kind: "supabase",
      name: "shop.order_notes",
      selection: "note",
    };
    a.overview.latest = {
      ...a.overview.runs[0],
      intent: "scan",
      coverage: "FULL",
      summary: {
        selected: 18,
        columns: {
          note: {
            inspected: 18,
            matched: 4,
            matches: { EMAIL_ADDRESS: 3, UK_POSTCODE: 2 },
          },
        },
      },
    };
    await render(<Discovery rows={[row]} manage connect review />);
    await expect.element(page.getByText("shop.order_notes.note")).toBeVisible();
    await expect.element(page.getByText("4 of 18")).toBeVisible();
    await expect.element(page.getByText("Email addresses · 3")).toBeVisible();
  });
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

  it("shows runtime availability and revokes an open confirmation after a refresh", async () => {
    const row = previousSource();
    row.attributes.overview.runs = [];
    row.attributes.enabled = row.attributes.validated = false;
    row.attributes.scope = {
      ...row.attributes.scope,
      setup: "approved",
      runtime: crypto.randomUUID(),
      runtime_state: "ready",
      runtime_expires: "2026-12-19T12:00:00Z",
    };
    const view = await render(<Discovery rows={[row]} manage connect review />);
    await page.getByRole("tab", { name: /Sources/ }).click();
    await expect
      .element(page.getByRole("button", { name: "New scan" }))
      .toBeDisabled();
    await page.getByRole("button", { name: "Validate access" }).click();
    await page.getByRole("checkbox").click();
    const next = structuredClone(row);
    next.attributes.scope.runtime = crypto.randomUUID();
    await view.rerender(<Discovery rows={[next]} manage connect review />);
    await expect.element(page.getByRole("checkbox")).not.toBeChecked();
    const offline = structuredClone(next);
    offline.attributes.scope.runtime_state = "offline";
    await view.rerender(<Discovery rows={[offline]} manage connect review />);
    await expect
      .element(page.getByText(/Access checks are unavailable/))
      .toBeVisible();
    await expect.element(page.getByRole("checkbox")).not.toBeInTheDocument();
  });

  it("shows empty history after a successful empty response", async () => {
    await render(<Discovery rows={[]} manage connect review />);

    await expect.element(page.getByText("No scans yet")).toBeVisible();
    expect(page.getByRole("alert").query()).toBeNull();
  });
});

it("shows the remaining AWS action until the customer session checks finish", async () => {
  const row = previousSource();
  row.attributes.enabled = row.attributes.validated = false;
  row.attributes.overview.runs = [];
  const stack = "OstyaDiscoveryReader-" + "a".repeat(32);
  row.attributes.scope = {
    ...row.attributes.scope,
    setup: "revoking",
    transition: { state: "reader_present", stack },
  };
  const view = await render(<Discovery rows={[row]} manage connect review />);
  await page.getByRole("tab", { name: /Sources/ }).click();
  await expect.element(page.getByText(stack)).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Open CloudFormation" }))
    .toHaveAttribute("rel", "noopener noreferrer");
  await expect
    .element(page.getByRole("button", { name: "New scan" }))
    .toBeDisabled();
  const waiting = structuredClone(row);
  waiting.attributes.scope.transition = {
    state: "session_wait",
    after: "2026-12-19T15:30:00Z",
  };
  await view.rerender(<Discovery rows={[waiting]} manage connect review />);
  await expect.element(page.getByText(/19 Dec 2026, 15:30 UTC/)).toBeVisible();
  await expect.element(page.getByText(stack)).not.toBeInTheDocument();
  const done = structuredClone(waiting);
  done.attributes.scope.setup = "revoked";
  done.attributes.scope.transition = { state: "verified" };
  await view.rerender(<Discovery rows={[done]} manage connect review />);
  await expect.element(page.getByText(/Role removal verified/)).toBeVisible();
});

it("pins the selected detector revision to a scan and hides editing from operators", async () => {
  const { change } = await import("../_actions");
  vi.mocked(change).mockResolvedValueOnce(true);
  const source = previousSource();
  const sample = {
    id: crypto.randomUUID(),
    family: crypto.randomUUID(),
    name: "Payroll reference",
    classification: "Internal",
    revision: 2,
    enabled: true,
  };
  await render(
    <Discovery
      rows={[source]}
      manage
      connect={false}
      review={false}
      detectors={[sample]}
    />,
  );
  await page.getByRole("tab", { name: "Detectors & policies" }).click();
  await expect
    .element(page.getByText("Payroll reference", { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Create detector" }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "New scan", exact: true }).click();
  await page.getByRole("checkbox", { name: /Payroll reference/ }).click();
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect
    .poll(() => vi.mocked(change).mock.calls.at(-1)?.[2])
    .toMatchObject({ detectors: [sample.id] });
  await expect
    .element(page.getByText("Scan requested", { exact: true }))
    .toBeVisible();
});
