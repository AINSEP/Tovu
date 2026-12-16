import path from "node:path";
import { defineConfig } from "@playwright/test";
import { createIsolatedJourneySite, isolatedJourneyWebServers, type IsolatedJourneySite } from "./e2e/support/isolated-journey-site.js";

/**
 * @file Savant AI-flow sweep (manual CI only: `.github/workflows/savant-ai-flows.yml`).
 *
 * Real OpenCode Local CLI runs against SubQ Savant on an isolated SQLite site. The provider config
 * reaches OpenCode through OPENCODE_CONFIG_CONTENT (the boot script keeps non-TOVU env, and the
 * daemon merges its own MCP entry into this value). The key is never inlined: OpenCode resolves
 * `{env:SUBQ_API_KEY}` itself. `agent.build.steps` is OpenCode's own per-run step cap.
 *
 * `testMatch` is `.flow.ts` under `e2e/savant`, so no other config ever discovers these tests.
 */
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const MODEL = process.env.SAVANT_MODEL || "subq/subq-savant-1.4";
const [provider, ...modelParts] = MODEL.split("/");
const modelId = modelParts.join("/");
if (!process.env.OPENCODE_CONFIG_CONTENT) {
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    ...(provider === "subq" ? { provider: { subq: { npm: "@ai-sdk/openai-compatible", name: "SubQ",
      options: { baseURL: process.env.SUBQ_BASE_URL || "https://api.subq.ai/v1", apiKey: "{env:SUBQ_API_KEY}" },
      models: { [modelId]: { name: modelId } } } } } : {}),
    agent: { build: { steps: 25 } },
  });
}
process.env.OPENCODE_DISABLE_AUTOUPDATE ??= "1";

/**
 * Serve the built admin from the API origin itself, as the packaged app does. Since 6920d402 the
 * API's loopback admission refuses any admin request whose Host is not the API's own authority, so
 * the journeys' separate Vite preview origin (proxying with the admin port's Host) gets 403 on
 * every /api/admin call, login included. The API target already builds the admin bundle and serves
 * it at /admin from TOVU_ADMIN_DIST. Workers reload this config and get the cached descriptor, so
 * this same rewrite runs there too and every process agrees on adminURL.
 */
function servedFromApi(site: IsolatedJourneySite): IsolatedJourneySite {
  return { ...site, adminURL: site.apiURL, ports: { ...site.ports, admin: site.ports.api } };
}

// The suite name must start with "journeys": the shared cleanup reporter only deletes
// `tovu-journeys-*` runtime dirs. Runtime "default", not "local-cli": that flag only makes the
// journeys globalSetup wait for the agent daemon at boot, but the API now launches it lazily on
// the first chat, so the wait always times out. savant.globalSetup selects OpenCode itself.
export default createIsolatedJourneySite({ suite: "journeys-savant" }, { database: "sqlite", runtime: "default" }).then(servedFromApi).then((site) => defineConfig({
  testDir: "./e2e/savant",
  testMatch: /\.flow\.ts$/,
  globalSetup: "./e2e/savant/savant.globalSetup.ts",
  metadata: { isolatedJourneySite: site, savantModel: MODEL },
  timeout: 15 * 60_000,
  expect: { timeout: 30_000 },
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  outputDir: path.join(REPO_ROOT, "development/test-results/savant/output"),
  reporter: [
    ["list"],
    ["html", { outputFolder: path.join(REPO_ROOT, "development/playwright-report/savant"), open: "never" }],
    ["json", { outputFile: path.join(REPO_ROOT, "development/test-results/savant/results.json") }],
    ["./e2e/support/journey-site-cleanup-reporter.ts", { sites: [site] }],
  ],
  use: {
    baseURL: site.adminURL,
    storageState: site.storageState,
    browserName: "chromium",
    locale: "en-US",
    timezoneId: "UTC",
    viewport: { width: 1440, height: 900 },
    headless: true,
    trace: "on",
    screenshot: "on",
    video: "off",
  },
  projects: [{ name: "savant" }],
  // Only the API (it builds and serves the admin); never the separate admin preview server.
  webServer: isolatedJourneyWebServers({ site }, { buildSiteChat: false }).slice(0, 1).map((server) => ({ ...server, url: `${site.apiURL}/admin/` })),
}));
