import { expect, type Page, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

import { TEST_CREDENTIALS } from "../helpers";

async function signInToScans(page: Page) {
  const { email, password } = TEST_CREDENTIALS.VALID;
  await page.goto("/sign-in?callbackUrl=%2Fscans");
  await expect(page).toHaveTitle("Ostya");
  await expect(page.getByRole("img", { name: "Ostya" })).toBeVisible();
  await page.getByLabel(/^Email\b/).fill(email);
  await page.getByLabel(/^Password\b/).fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/scans(?:\?|$)/);
}

test("a persisted fixture finding is visible from its completed scan", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signInToScans(page);
  const scan = page.getByRole("row").filter({
    hasText: "Ostya milestone 0 fixture scan",
  });
  await expect(scan).toBeVisible();
  await scan.getByRole("button", { name: "Open actions menu" }).click();
  await page.getByRole("menuitem", { name: "View Findings" }).click();
  await expect(page).toHaveURL(/\/findings\?/);
  await expect(
    page.getByText(
      "S3 bucket is not publicly accessible to Everyone or Authenticated Users",
      { exact: true },
    ),
  ).toBeVisible({ timeout: 60_000 });
});

test("the narrow launch dialog keeps its actions visible and restores keyboard focus", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 375, height: 812 });
  await signInToScans(page);
  const launch = page
    .getByRole("group", { name: "Scan tabs" })
    .getByRole("button", { name: "Launch Scan", exact: true });
  await expect(launch).toBeEnabled();
  await launch.press("Enter");

  const dialog = page.getByRole("dialog", { name: "Launch A Scan" });
  await expect(dialog).toBeFocused();
  for (const name of ["Cancel", "Launch Scan"]) {
    await expect(
      dialog.getByRole("button", { name, exact: true }),
    ).toBeInViewport({
      ratio: 1,
    });
  }

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(launch).toBeFocused();
});

test("an AWS scan opens its saved architecture evidence", async ({ page }) => {
  test.setTimeout(90_000);
  await signInToScans(page);
  const scan = page
    .getByRole("row")
    .filter({ hasText: "Ostya milestone 0 fixture scan" });
  await scan.getByRole("button", { name: "Open actions menu" }).click();
  await page
    .getByRole("menuitem", { name: "View Architecture Evidence" })
    .click();
  await expect(page).toHaveURL(/\/scans\/[^/]+\/architecture$/);
  await expect(
    page.getByText("queue/dead-letter", { exact: false }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("queue/redrive", { exact: false }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Redrive threshold 5", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Access denied", { exact: true })).toBeVisible();
  const inspect = page.getByRole("button", { name: "Inspect queue/redrive" });
  await inspect.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("list", { name: "Source evidence" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.getByText("125%", { exact: true })).toBeVisible();
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export SVG" }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toMatch(
    /^ostya-[a-f0-9]+-[a-f0-9]+\.svg$/,
  );
  const exported = await readFile((await download.path())!, "utf8");
  expect(exported).toContain("Scan ");
  expect(exported).toContain("Revision ");
  expect(exported).toContain("Ostya");
  expect(exported).toContain("data:image/svg+xml,");
  await expect(await page.request.get("/architecture/aws/sqs.svg")).toBeOK();
  expect(exported.match(/marker-end=/g)).toHaveLength(2);
  await page.getByText("Snapshot information", { exact: true }).click();
  await page.getByRole("link", { name: /^[a-f0-9-]{36}$/ }).click();
  await expect(page).toHaveURL(/\?version=[a-f0-9-]{36}$/);
  await expect(
    page.getByText("queue/redrive", { exact: false }).first(),
  ).toBeVisible();
});
