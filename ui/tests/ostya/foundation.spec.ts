import { expect, test } from "@playwright/test";

import { TEST_CREDENTIALS } from "../helpers";

test("a persisted fixture finding is visible from its completed scan", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { email, password } = TEST_CREDENTIALS.VALID;
  await page.goto("/sign-in?callbackUrl=%2Fscans");
  await expect(page).toHaveTitle("Ostya");
  await expect(page.getByRole("img", { name: "Ostya" })).toBeVisible();
  await page.getByLabel(/^Email\b/).fill(email);
  await page.getByLabel(/^Password\b/).fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/scans(?:\?|$)/);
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
