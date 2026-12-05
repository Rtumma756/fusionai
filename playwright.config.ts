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
 * Port 3000 is the default; set FUSIONAI_TEST_PORT when it is taken
 * (another app's dev server), e.g. FUSIONAI_TEST_PORT=3100 npm test.
 *
 * The live site is NOT the regression target — use
 * `node scripts/smoke-live.mjs` for the post-deploy live smoke check.
 */
const PORT = process.env.FUSIONAI_TEST_PORT ?? "3000";

export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
  },
  webServer: {
    command: `PORT=${PORT} npm run start`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
