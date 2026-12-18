import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { render } from "@/__tests__/render-browser";

import type { Detector } from "../_lib/detectors";

import { DetectorLibrary } from "./detectors";

describe("Custom detectors", () => {
  it("requires current test results and approval before publishing a new rule", async () => {
    const saved: Detector = {
      id: crypto.randomUUID(),
      family: crypto.randomUUID(),
      name: "Payroll code",
      classification: "Confidential",
      revision: 1,
      enabled: true,
      definition: {
        kind: "pattern",
        value: "EMP-",
        width: 8,
        alphabet: "digits",
      },
    };
    const publish = vi.fn(async () => saved);
    const test = vi.fn(async () => [1, 0]);
    const changed = vi.fn();
    await render(
      <DetectorLibrary
        items={[]}
        editor={{ test, publish }}
        changed={changed}
      />,
    );
    await page.getByRole("button", { name: "Create detector" }).click();
    const name = page.getByRole("textbox", { name: "Detector name" });
    await name.fill("Payroll code");
    const run = page.getByRole("button", { name: "Test rule" });
    const save = page.getByRole("button", { name: "Publish detector" });
    await expect.element(save).toBeDisabled();
    await run.click();
    await expect
      .element(page.getByText("1 match", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByText("No match", { exact: true }))
      .toBeVisible();
    await page.getByRole("textbox", { name: "Prefix" }).fill("ID-");
    await expect.element(save).toBeDisabled();
    await expect
      .element(page.getByText("1 match", { exact: true }))
      .not.toBeInTheDocument();
    await page.getByRole("textbox", { name: "Prefix" }).fill("EMP-");
    await run.click();
    await page.getByRole("checkbox", { name: /approve/i }).click();
    await save.click();
    await expect.poll(() => changed.mock.calls.length).toBe(1);
    expect(publish.mock.calls[0]).toEqual([
      expect.objectContaining({
        name: "Payroll code",
        confirm: true,
        definition: expect.objectContaining({
          kind: "pattern",
          value: "EMP-",
          width: 8,
        }),
      }),
    ]);
  });
});

function revision(revision: number, enabled: boolean): Detector {
  return {
    id: crypto.randomUUID(),
    family: crypto.randomUUID(),
    name: "Project marker",
    classification: "Internal",
    revision,
    enabled,
    definition: { kind: "exact", value: "Orchid" },
  };
}

it("disables the current version without saving draft edits or requiring examples", async () => {
  const current = revision(1, true);
  const publish = vi.fn(async () => null);
  const test = vi.fn();
  await render(
    <DetectorLibrary
      items={[current]}
      editor={{ test, publish }}
      changed={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: /Edit detector/ }).click();
  await page.getByRole("textbox", { name: "Word or phrase" }).fill("Marigold");
  await page.getByRole("checkbox", { name: "Enabled" }).click();
  await page.getByRole("checkbox", { name: /approve disabling/ }).click();
  await page.getByRole("button", { name: "Disable detector" }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Could not publish");
  expect(test).not.toHaveBeenCalled();
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({
      previous: current.id,
      definition: current.definition,
      enabled: false,
      confirm: true,
    }),
  );
});

it("requires a fresh test to restore an earlier version against the latest revision", async () => {
  const original = revision(1, true);
  const disabled = { ...revision(2, false), family: original.family };
  const publish = vi.fn(async () => ({
    ...original,
    id: crypto.randomUUID(),
    revision: 3,
  }));
  const test = vi.fn(async () => [1, 0]);
  await render(
    <DetectorLibrary
      items={[disabled, original]}
      editor={{ test, publish }}
      changed={vi.fn()}
    />,
  );
  await page.getByText("Version history").click();
  await page.getByRole("button", { name: "Restore v1" }).click();
  const button = page.getByRole("button", { name: "Publish revision" });
  await expect.element(button).toBeDisabled();
  await page
    .getByRole("textbox", { name: "Synthetic examples" })
    .fill("Orchid\nLily");
  await page.getByRole("button", { name: "Test rule" }).click();
  await page.getByRole("checkbox", { name: /I approve/ }).click();
  await button.click();
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent("v3 published");
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({
      previous: disabled.id,
      definition: original.definition,
      enabled: true,
    }),
  );
});

it("checks keyword list entries locally and sends literals to the test endpoint", async () => {
  const test = vi.fn(async () => [1, 0]);
  await render(
    <DetectorLibrary
      items={[]}
      editor={{ test, publish: vi.fn() }}
      changed={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Create detector" }).click();
  await page.getByRole("combobox", { name: "Matching method" }).click();
  await page.getByRole("option", { name: "Keyword list" }).click();
  const values = page.getByRole("textbox", { name: "Words or phrases" });
  const button = page.getByRole("button", { name: "Test rule" });
  await values.fill("Orchid\nX");
  await button.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("2–64 characters");
  expect(test).not.toHaveBeenCalled();
  await values.fill("Orchid\nMarigold");
  await button.click();
  expect(test).toHaveBeenCalledWith({
    definition: { kind: "dictionary", value: "Orchid\nMarigold" },
    samples: ["Orchid", "Lily"],
  });
});
