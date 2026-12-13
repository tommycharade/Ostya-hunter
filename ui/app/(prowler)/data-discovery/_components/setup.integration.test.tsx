import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { render } from "@/__tests__/render-browser";

import { Setup, Disconnect, SavedApproval } from "./setup";

const bucket = {
  id: crypto.randomUUID(),
  attributes: {
    name: "sample-invoices",
    kind: "s3",
    account: "222222222222",
    region: "eu-west-2",
    reason: "",
    registered: false,
    observed: "2026-12-13T09:00:00Z",
  },
};
const group = {
  ...bucket,
  id: crypto.randomUUID(),
  attributes: {
    ...bucket.attributes,
    name: "/synthetic/short-lived-worker",
    kind: "logs",
  },
};
const stale = {
  ...bucket,
  id: crypto.randomUUID(),
  attributes: {
    ...bucket.attributes,
    name: "stale-bucket",
    reason: "Missing from recent inventory",
  },
};
const approval = {
  ticket: "sealed",
  digest: "a".repeat(64),
  template: "fixture",
  expires: "2030-12-13T09:15:00Z",
  processing: "111111111111",
  retention: 30,
  hold: false,
  revision: 1,
  ...bucket.attributes,
};
function actions() {
  return {
    list: vi.fn().mockResolvedValue({
      data: [bucket, group, stale],
      meta: { next: false },
    }),
    prepare: vi.fn().mockResolvedValue(approval),
    approve: vi.fn().mockResolvedValue(true),
    disconnect: vi.fn(),
    revisit: vi.fn(),
    begin: vi.fn(),
    finish: vi.fn(),
  };
}
const button = (name: string | RegExp) => page.getByRole("button", { name });

describe("Source onboarding", () => {
  it("requires a scoped selection and explicit approval before saving", async () => {
    const api = actions();
    const done = vi.fn();
    await render(<Setup api={api} done={done} />);
    await button("Choose source").click();
    await expect.element(button(/stale-bucket/)).toBeDisabled();
    await button(/sample-invoices/).click();
    await page.getByLabelText("Folder prefix").fill("approved/");
    await button("Review access").click();
    expect(api.prepare).toHaveBeenCalledWith({
      asset: bucket.id,
      mode: "prefix",
      selector: "approved/",
      version: "",
      kms: "",
    });
    await expect.element(button("Approve scope")).toBeDisabled();
    await page.getByRole("checkbox").click();
    await button("Approve scope").click();
    expect(api.approve).toHaveBeenCalledExactlyOnceWith({
      ticket: approval.ticket,
      digest: approval.digest,
      consent: true,
    });
    expect(done).toHaveBeenCalledOnce();
  });

  it("allows recovery, keeps logs separate and discards abandoned reviews", async () => {
    const api = actions();
    api.list.mockResolvedValueOnce(null);
    api.prepare.mockResolvedValue({ ...approval, ...group.attributes });
    api.approve.mockResolvedValue(false);
    await render(<Setup api={api} done={vi.fn()} />);
    await button("Choose source").click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    await button("Refresh inventory").click();
    await button(/short-lived-worker/).click();
    expect(page.getByLabelText("Folder prefix").query()).toBeNull();
    await button("Review access").click();
    expect(api.prepare).toHaveBeenCalledWith({
      asset: group.id,
      mode: "logs",
      selector: "",
      version: "",
      kms: "",
    });
    await page.getByRole("checkbox").click();
    await button("Approve scope").click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    await button("Cancel setup").click();
    await button("Choose source").click();
    expect(button("Approve scope").query()).toBeNull();
  });
});

it("moves keyboard focus between steps and retains edits without retaining consent", async () => {
  const api = actions();
  await render(<Setup api={api} done={vi.fn()} />);
  await button("Choose source").click();
  await expect
    .element(page.getByRole("heading", { name: "AWS inventory" }))
    .toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect.element(button("Cancel setup")).toHaveFocus();
  await button(/sample-invoices/).click();
  await page.getByLabelText("Folder prefix").fill("approved/");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("heading", { name: "Review access" }))
    .toHaveFocus();
  await page.getByRole("checkbox").click();
  await button("Edit scope").click();
  await expect
    .element(page.getByLabelText("Folder prefix"))
    .toHaveValue("approved/");
  await button("Review access").click();
  await expect.element(button("Approve scope")).toBeDisabled();
  expect(api.approve).not.toHaveBeenCalled();
});

it("does not request disconnection until confirmed and handles denial", async () => {
  const api = actions();
  const done = vi.fn();
  api.disconnect.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await render(<Disconnect api={api} source={bucket.id} done={done} />);
  await button("Disconnect").click();
  await button("Keep source").click();
  expect(api.disconnect).not.toHaveBeenCalled();
  await button("Disconnect").click();
  await button("Confirm disconnect").click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(done).not.toHaveBeenCalled();
  await button("Confirm disconnect").click();
  expect(done).toHaveBeenCalledOnce();
});

it("loads a saved decision on demand and removes its contents when closed", async () => {
  const api = actions();
  api.revisit
    .mockResolvedValueOnce({
      template: "approved-folder",
      digest: "d".repeat(64),
    })
    .mockResolvedValueOnce(null);
  await render(<SavedApproval api={api} source={bucket.id} />);
  expect(api.revisit).not.toHaveBeenCalled();
  await button("View approval").click();
  await expect.element(page.getByText("approved-folder")).toBeVisible();
  await button("Hide approval").click();
  expect(page.getByText("approved-folder").query()).toBeNull();
  await button("View approval").click();
  await expect.element(page.getByRole("alert")).toBeVisible();
});
