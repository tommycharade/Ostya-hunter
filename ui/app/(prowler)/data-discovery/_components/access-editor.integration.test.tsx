import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { render } from "@/__tests__/render-browser";

import { AccessEditor } from "./access-editor";

const admin = {
  id: crypto.randomUUID(),
  name: "Administrator",
  manage_scans: true,
  manage_account: true,
  manage_providers: true,
};
const viewer = {
  id: crypto.randomUUID(),
  name: "Analyst",
  manage_scans: false,
  manage_account: false,
  manage_providers: false,
};

describe("Organisation access", () => {
  it("requires metadata read, respects platform limits and removes dependent grants", async () => {
    const save = vi.fn().mockResolvedValue(true);
    await render(
      <AccessEditor
        access={{ rights: [], roles: [admin, viewer] }}
        save={save}
      />,
    );
    await page.getByText("Organisation access").click();
    await page.getByRole("switch").click();
    const grant = (name: string) => page.getByRole("checkbox", { name });
    const read = grant("Administrator · Read metadata");
    const scan = grant("Administrator · Run scans");
    await expect.element(scan).toBeDisabled();
    await read.click();
    await scan.click();
    await expect.element(scan).toBeChecked();
    await read.click();
    await expect.element(scan).not.toBeChecked();
    await grant("Analyst · Read metadata").click();
    await expect.element(grant("Analyst · Run scans")).toBeDisabled();
    await page.getByRole("button", { name: "Save access" }).click();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("Access saved.");
    expect(save).toHaveBeenCalledExactlyOnceWith({
      enabled: true,
      read: [viewer.id],
      scan: [],
      configure: [],
      review: [],
      evidence: [],
      export: [],
    });
  });
});
