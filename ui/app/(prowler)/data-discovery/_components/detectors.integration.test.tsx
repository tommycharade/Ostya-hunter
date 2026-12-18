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
    const test = vi.fn(async () => ({
      counts: [1, 0],
      spans: [[[0, 6] as [number, number]], []],
    }));
    const changed = vi.fn();
    await render(
      <DetectorLibrary
        items={[]}
        editor={{ suggest: vi.fn(), test, publish }}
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
      editor={{ suggest: vi.fn(), test, publish }}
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
  const test = vi.fn(async () => ({
    counts: [1, 0],
    spans: [[[0, 6] as [number, number]], []],
  }));
  await render(
    <DetectorLibrary
      items={[disabled, original]}
      editor={{ suggest: vi.fn(), test, publish }}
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
  const test = vi.fn(async () => ({
    counts: [1, 0],
    spans: [[[0, 6] as [number, number]], []],
  }));
  await render(
    <DetectorLibrary
      items={[]}
      editor={{ suggest: vi.fn(), test, publish: vi.fn() }}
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

it("highlights only returned Unicode spans and clears them on edits", async () => {
  const test = vi.fn(async () => ({
    counts: [2, 0],
    spans: [
      [
        [2, 14],
        [16, 28],
      ],
      [],
    ] as [number, number][][],
  }));
  await render(
    <DetectorLibrary
      items={[]}
      editor={{ suggest: vi.fn(), test, publish: vi.fn() }}
      changed={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Create detector" }).click();
  await page
    .getByRole("textbox", { name: "Synthetic examples" })
    .fill("✨ EMP-12345678, EMP-00000001\n<em>EMP-123</em>");
  await page.getByRole("button", { name: "Test rule" }).click();
  await expect
    .element(page.getByText("2 matches", { exact: true }))
    .toBeVisible();
  expect(
    Array.from(document.querySelectorAll("mark"), (node) => node.textContent),
  ).toEqual(["EMP-12345678", "EMP-00000001"]);
  await expect
    .element(page.getByText("<em>EMP-123</em>", { exact: true }))
    .toBeVisible();
  await page.getByRole("checkbox", { name: /I approve/ }).click();
  await page.getByRole("button", { name: /Advanced options/ }).click();
  await page
    .getByRole("textbox", { name: /Exclude exact/ })
    .fill("EMP-00000001");
  expect(document.querySelectorAll("mark")).toHaveLength(0);
  await expect
    .element(page.getByRole("button", { name: "Publish detector" }))
    .toBeDisabled();
});

it("opens active template conditions, protects edits and resets them on replacement", async () => {
  await render(
    <DetectorLibrary
      items={[]}
      editor={{ suggest: vi.fn(), test: vi.fn(), publish: vi.fn() }}
      changed={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Create detector" }).click();
  const advanced = page.getByRole("button", { name: /Advanced options/ });
  await expect.element(advanced).toHaveAttribute("aria-expanded", "false");
  const templates = page.getByRole("button", { name: "Templates" });
  await templates.click();
  await page.getByRole("button", { name: /Account number/ }).click();
  await expect.element(advanced).toHaveAttribute("aria-expanded", "true");
  await expect
    .element(page.getByRole("textbox", { name: /Context words/ }))
    .toHaveValue("account");
  await advanced.click();
  await expect.element(page.getByText("1 active")).toBeVisible();
  await templates.click();
  await page.getByRole("button", { name: /Customer reference/ }).click();
  await page.getByRole("button", { name: "Back to manual entry" }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Detector name" }))
    .toHaveValue("Account number");
  await templates.click();
  await page.getByRole("button", { name: /Project names/ }).click();
  await page.getByRole("button", { name: "Use template" }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Words or phrases" }))
    .toHaveValue("Orchid\nMarigold");
  await expect.element(advanced).toHaveAttribute("aria-expanded", "false");
  await advanced.click();
  await expect
    .element(page.getByRole("textbox", { name: /Context words/ }))
    .toHaveValue("");
});

it("reviews an AI draft, recovers from ambiguity and still needs a separate test and approval", async () => {
  const draft = {
    definition: {
      kind: "pattern" as const,
      value: "PAY-",
      alphabet: "digits" as const,
      width: 8,
    },
    samples: ["PAY-12345678", "No identifier here"],
  };
  const suggest = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(draft);
  const test = vi.fn(async () => ({
    counts: [1, 0],
    spans: [[[0, 12]], []] as [number, number][][],
  }));
  const publish = vi.fn(async () => null);
  await render(
    <DetectorLibrary
      items={[]}
      editor={{ suggest, test, publish }}
      changed={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Create detector" }).click();
  await page.getByRole("textbox", { name: "Detector name" }).fill("Payroll");
  await page.getByRole("button", { name: "Describe with AI" }).click();
  const prompt = page.getByRole("textbox", { name: "Describe what to find" });
  await prompt.fill("Find things");
  const create = page.getByRole("button", { name: "Draft rule" });
  await create.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Could not draft");
  await page.getByRole("button", { name: "Payroll IDs" }).click();
  await create.click();
  const use = page.getByRole("button", { name: "Use draft" });
  await expect.element(use).toBeVisible();
  await prompt.fill("Changed description");
  await expect.element(use).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Payroll IDs" }).click();
  await create.click();
  await use.click();
  await expect
    .element(page.getByRole("textbox", { name: "Detector name" }))
    .toHaveValue("Payroll");
  await expect
    .element(page.getByRole("textbox", { name: "Prefix" }))
    .toHaveValue("PAY-");
  expect(test).not.toHaveBeenCalled();
  const save = page.getByRole("button", { name: "Publish detector" });
  await expect.element(save).toBeDisabled();
  await page.getByRole("button", { name: "Test rule" }).click();
  expect(test).toHaveBeenCalledWith(draft);
  await expect.element(save).toBeDisabled();
  await page.getByRole("checkbox", { name: /I approve/ }).click();
  await save.click();
  expect(publish).toHaveBeenCalledWith({
    ...draft,
    enabled: true,
    confirm: true,
    name: "Payroll",
    classification: "Confidential",
  });
});
