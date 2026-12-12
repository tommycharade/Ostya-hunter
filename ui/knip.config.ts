import type { KnipConfig } from "knip";

// Baseline: CI runs `lint:knip`, whose `--max-issues` equals the current
// inventory of unused code. Lower it in the same PR that removes issues.
const config: KnipConfig = {
  entry: [
    // Next.js app conventions (pages, layouts, errors, route handlers)
    "app/**/page.{ts,tsx}",
    "app/**/layout.{ts,tsx}",
    "app/**/error.{ts,tsx}",
    "app/**/route.ts",

    // Loaded explicitly by the Ostya milestone workflow.
    "playwright.ostya.config.ts",

    // Auth.js configuration
    "auth.config.ts",

    // Sentry runtime configs (dynamically imported by instrumentation.ts)
    "sentry/sentry.server.config.ts",
    "sentry/sentry.edge.config.ts",

    // Note: Next.js auto-loaded entries (instrumentation.ts, instrumentation-client.ts,
    // proxy.ts — the renamed middleware) are detected by knip's built-in Next.js plugin
    // and do not need explicit entries here.

    // Build/postinstall scripts
    "scripts/*.js",
  ],
  // The embedded canvas is its own npm package with a separate Vite build.
  // Follow imports from Hunter (including the shared canvas protocol).
  project: ["**/*.{ts,tsx,js,jsx}", "!architect-canvas/**"],
  // Re-exports consumed only by the Prowler Cloud overlay.
  ignore: ["components/ui/**"],
  ignoreDependencies: [
    // Next.js image optimization — loaded at build time, no static import
    "sharp",
    // Sentry instrumentation hooks — loaded via require() by the runtime
    "import-in-the-middle",
    "require-in-the-middle",
  ],
  ignoreExportsUsedInFile: {
    interface: true,
    type: true,
  },
};

export default config;
