import { expect, type Page, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

import { TEST_CREDENTIALS } from "../helpers";
import { WorkloadsPage } from "./workloads-page";

async function signInToFixture(
  page: Page,
  target: "scans" | "workloads" = "scans",
) {
  const { email, password } = TEST_CREDENTIALS.VALID;
  await page.goto("/sign-in?callbackUrl=%2F" + target);
  await expect(page).toHaveTitle("Ostya");
  await expect(page.getByRole("img", { name: "Ostya" })).toBeVisible();
  await page.getByLabel(/^Email\b/).fill(email);
  await page.getByLabel(/^Password\b/).fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/" + target, {
    timeout: 60000,
  });
}

test("a persisted fixture finding is visible from its completed scan", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signInToFixture(page);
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
  await signInToFixture(page);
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
  await signInToFixture(page);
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

test(
  "a suggested workload opens a deployment with keyboard navigation and retained history",
  { tag: ["@e2e", "@workloads", "@WORKLOAD-E2E-001"] },
  async ({ page }) => {
    test.setTimeout(90_000);
    await signInToFixture(page, "workloads");
    await page.getByRole("link", { name: "main", exact: true }).click();
    const workloads = new WorkloadsPage(page);
    const canvas = workloads.canvas;
    await expect(canvas.getByText("ELK Layered")).toBeVisible();
    await expect(
      canvas.getByRole("img", { name: /Services:/ }),
    ).toHaveAttribute("src", /data-aws-topology/);
    const main = canvas.getByRole("button", { name: /SQS · Suggested main/ });
    await expect(main).toBeVisible();
    await main.press("Enter");
    const inspector = page.getByRole("complementary", {
      name: "Resource details",
    });
    await expect(
      inspector.getByRole("heading", { name: "main", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await expect(
      inspector.getByText(/unsupported|not supported/i),
    ).toBeVisible();
    const dialog = await workloads.reviewSuggestions();
    const apply = dialog.getByRole("button", { name: "Apply change" });
    await expect(apply).toBeDisabled();
    await dialog
      .getByRole("checkbox", { name: /^main\b/i })
      .first()
      .click();
    await expect(apply).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await expect(main).toHaveAttribute("aria-pressed", "true");
    await workloads.openLatestRevision();
    await expect(page.getByText(/Historical view/)).toBeVisible();
    await expect(workloads.manage).toHaveCount(0);
    await expect(main).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("link", { name: "Latest results" }).click();
    await expect(workloads.history).toBeVisible();
  },
);
