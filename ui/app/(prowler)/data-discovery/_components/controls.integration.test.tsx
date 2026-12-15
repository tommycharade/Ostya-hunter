import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { render } from "@/__tests__/render-browser";

import type { Source } from "../_lib/schema";

import { ScanForm } from "./controls";
import { ScheduleStatus } from "./schedule-status";

vi.mock("@/app/(prowler)/data-discovery/_actions", () => ({
  evidence: vi.fn(),
}));

const requestKey = "83f6dd1d-c39d-4ac6-899e-7ce1f584b557";
const id = "4c37c99a-24ee-4031-820d-b4e7de8f759f";

async function mount({
  logs = false,
  supabase = false,
  validated = true,
  connect = true,
  running = false,
  managed = false,
} = {}) {
  const submit = vi.fn();
  const source: Source = {
    id,
    attributes: {
      validated,
      enabled: true,
      scope: {
        ...(managed && {
          runtime: id,
          timer: true,
          runtime_state: "ready" as const,
          setup: "approved" as const,
        }),
        kind: supabase ? "supabase" : logs ? "logs" : "s3",
        region: "eu-west-2",
        account: "111111111111",
        processing: "222222222222",
        name: "training",
        label: "Test",
        selection: "Current",
        definition: "fixture",
        digest: "local",
        revision: 1,
        customer: "",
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
        runs: running
          ? [
              {
                id: crypto.randomUUID(),
                state: "RUNNING",
                intent: "scan",
                stale: false,
                revision: 1,
                coverage: "NONE",
                at: "2026-01-01T00:00:00Z",
                finished: null,
                context: {
                  owner: "",
                  application: "",
                  exposure: "",
                  association: "",
                },
                summary: {},
              },
            ]
          : [],
      },
    },
  };
  await render(
    <ScanForm
      rows={[source]}
      connect={connect}
      requestKey={requestKey}
      busy={false}
      submit={submit}
    />,
  );
  return submit;
}

describe("Data Discovery scan submission", () => {
  it("shows the processing account and submits only a preflight for a new source", async () => {
    const submit = await mount({ validated: false });
    await expect
      .element(page.getByText(/platform account 222222222222/))
      .toBeVisible();
    await page.getByRole("button", { name: "Validate access" }).click();
    expect(submit).toHaveBeenCalledExactlyOnceWith(id, "validate", {
      key: requestKey,
    });
  });

  it.each([true, false])(
    "requires separate consent bound to the managed runtime (logs %s)",
    async (logs) => {
      const submit = await mount({ validated: false, managed: true, logs });
      const button = page.getByRole("button", { name: "Validate access" });
      await expect.element(button).toBeDisabled();
      const consent = page.getByRole("checkbox", {
        name: logs ? /one masked event/ : /one byte/,
      });
      await consent.click();
      await expect.element(button).toBeEnabled();
      await button.click();
      expect(submit).toHaveBeenCalledExactlyOnceWith(id, "validate", {
        key: requestKey,
        runtime: id,
        confirm_probe: true,
      });
    },
  );

  it("directs a scan manager without registration permission to an administrator", async () => {
    await mount({ validated: false, connect: false });
    await expect
      .element(page.getByText(/Ask a provider administrator/))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Validate access" }))
      .not.toBeInTheDocument();
  });

  it("blocks overlapping submissions and shows where to find the active job", async () => {
    await mount({ running: true });
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("A job is active. Check Scan history.");
    await expect
      .element(page.getByRole("button", { name: "Start scan" }))
      .not.toBeInTheDocument();
  });

  it("submits only a bounded one-off scan for Supabase", async () => {
    const submit = await mount({ supabase: true });
    await expect
      .element(page.getByRole("spinbutton", { name: "Row limit" }))
      .toHaveValue(100);
    await page.getByRole("button", { name: "Start scan" }).click();
    expect(submit).toHaveBeenCalledExactlyOnceWith(id, "run", {
      key: requestKey,
      mode: "full",
      rule: "clarify",
      frequency: "0",
      seconds: "300",
      hours: 1,
      units: "100",
      bytes: 16777216,
    });
  });

  it("enforces the object limit and converts the selected MiB to bytes", async () => {
    const submit = await mount();
    const units = page.getByRole("spinbutton", { name: "Object limit" });
    const start = page.getByRole("button", { name: "Start scan" });
    await units.fill("1001");
    await start.click();
    expect(submit).not.toHaveBeenCalled();
    await units.fill("7");
    await page.getByRole("spinbutton", { name: "Read budget (MiB)" }).fill("3");
    await start.click();
    expect(submit).toHaveBeenCalledExactlyOnceWith(id, "run", {
      key: requestKey,
      mode: "full",
      rule: "clarify",
      frequency: "0",
      seconds: "300",
      hours: 1,
      units: "7",
      bytes: 3145728,
    });
  });

  it("saves a managed schedule without starting a scan", async () => {
    const submit = await mount({ managed: true, logs: true });
    await page.getByRole("combobox", { name: "Schedule" }).click();
    await page.getByRole("option", { name: "Hourly" }).click();
    const save = page.getByRole("button", { name: "Save schedule" });
    await expect.element(save).toBeDisabled();
    await page.getByRole("checkbox", { name: /recurring/ }).click();
    await expect.element(save).toBeEnabled();
    await page.getByRole("spinbutton", { name: "Event limit" }).fill("10");
    await expect.element(save).toBeDisabled();
    await expect.element(page.getByText(/240 events/)).toBeVisible();
    await page.getByRole("checkbox", { name: /recurring/ }).click();
    await save.click();
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      id,
      "schedule",
      expect.objectContaining({
        frequency: "1",
        runtime: id,
        previous: null,
        confirm_schedule: true,
      }),
    );
  });

  it("drops the fixed end time when switching a historical log window to hourly", async () => {
    const submit = await mount({ logs: true });
    const end = page.getByLabelText(/Window end in local time/);
    await end.fill("2025-01-18T13:00");
    await page.getByRole("spinbutton", { name: "Previous hours" }).fill("12");
    await page.getByRole("combobox", { name: "Schedule" }).click();
    await page.getByRole("option", { name: "Hourly" }).click();
    await expect.element(end).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Start scan" }).click();
    expect(submit).toHaveBeenCalledExactlyOnceWith(id, "run", {
      key: requestKey,
      mode: "full",
      rule: "clarify",
      frequency: "1",
      hours: "12",
      units: "100",
      seconds: "300",
      bytes: 67108864,
    });
  });
});

it.each([true, false])(
  "pins the displayed revision for schedule changes (paused %s)",
  async (paused) => {
    const submit = vi.fn();
    const previous = crypto.randomUUID();
    await render(
      <ScheduleStatus
        source={id}
        runtime={id}
        schedule={{
          id: previous,
          frequency: 24,
          mode: "sample",
          revision: 3,
          units: 30,
          bytes: 1048576,
          seconds: 300,
          paused,
          recent: [
            { revision: 3, outcome: "BUDGET", at: "2026-12-13T00:00:00Z" },
          ],
        }}
        connect
        canResume
        busy={false}
        submit={submit}
      />,
    );
    const action = page.getByRole("button", {
      name: paused ? "Resume schedule" : "Pause schedule",
    });
    if (paused) {
      await expect.element(action).toBeDisabled();
      await page.getByRole("checkbox", { name: /future runs/ }).click();
    }
    await action.click();
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      id,
      paused ? "resume" : "pause",
      {
        runtime: id,
        previous,
        key: expect.any(String),
        ...(paused && { confirm_schedule: true }),
      },
    );
  },
);
