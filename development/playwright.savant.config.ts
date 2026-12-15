import path from "node:path";
import { defineConfig } from "@playwright/test";
import { createIsolatedJourneySite, isolatedJourneyWebServers } from "./e2e/support/isolated-journey-site.js";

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

export default createIsolatedJourneySite({ suite: "savant-flows" }, { database: "sqlite", runtime: "local-cli" }).then((site) => defineConfig({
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
  webServer: isolatedJourneyWebServers({ site }, { buildSiteChat: false }),
}));
