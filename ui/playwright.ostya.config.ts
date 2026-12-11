import { defineConfig } from "@playwright/test";

import { getBaseConfig } from "./playwright.base";

export default defineConfig({
  ...getBaseConfig(),
  testMatch: "foundation.spec.ts",
});
