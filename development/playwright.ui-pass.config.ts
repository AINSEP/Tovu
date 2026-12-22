import path from "node:path";
import { defineConfig } from "@playwright/test";
import { createIsolatedJourneySite, isolatedJourneyWebServers } from "./e2e/support/isolated-journey-site.js";

/**
 * @file Screenshot pass over every admin screen (CI only: `.github/workflows/ui-pass-shots.yml`).
 * A fresh isolated SQLite site per job holds only made-up rows; nothing here asserts on looks.
 * The suite name starts with "journeys" so the shared cleanup reporter may delete its runtime dir.
 */
const REPO_ROOT = path.resolve(import.meta.dirname, "..");

export default createIsolatedJourneySite({ suite: "journeys-uipass" }, { database: "sqlite", serveAdminFromApi: true }).then((site) => defineConfig({
  testDir: "./e2e/ui-pass",
  testMatch: /ui-pass\.shots\.ts$/,
  globalSetup: "./e2e/journeys/journeys.globalSetup.ts",
  metadata: { isolatedJourneySite: site },
  timeout: 5 * 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  outputDir: path.join(REPO_ROOT, "development/test-results/ui-pass/output"),
  reporter: [["list"], ["./e2e/support/journey-site-cleanup-reporter.ts", { site }]],
  use: {
    baseURL: site.adminURL,
    storageState: site.storageState,
    browserName: "chromium",
    locale: "en-US",
    timezoneId: "UTC",
    viewport: { width: 1440, height: 900 },
    headless: true,
    actionTimeout: 5_000,
    navigationTimeout: 30_000,
  },
  projects: [{ name: "ui-pass" }],
  // The switcher is what makes Sites (and importing a site) real; HOME and the sites home are throwaway.
  webServer: [isolatedJourneyWebServers({ site })].flat().map((server) => ({ ...server, env: { ...server.env, TOVU_ENABLE_SITE_SWITCHER: "1" } })),
}));
