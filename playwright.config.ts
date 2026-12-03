import { defineConfig } from "@playwright/test";

/**
 * FusionAI regression config.
 *
 * Run against a LOCAL PRODUCTION build:
 *   npm run build && npm test
 * (`webServer` below starts `next start`; build first so the server
 * serves the code under test. `reuseExistingServer` lets you start
 * it by hand instead.)
 *
 * The live site is NOT the regression target — use
 * `node scripts/smoke-live.mjs` for the post-deploy live smoke check.
 */
export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "http://localhost:3000",
  },
  webServer: {
    command: "npm run start",
    url: "http://localhost:3000",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
