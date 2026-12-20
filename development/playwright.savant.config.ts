import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "@playwright/test";
import { createIsolatedJourneySite, isolatedJourneyWebServers, type IsolatedJourneySite } from "./e2e/support/isolated-journey-site.js";

/**
 * @file Savant AI-flow sweep (manual CI only: `.github/workflows/savant-ai-flows.yml`).
 *
 * Real OpenCode Local CLI runs against SubQ Savant on an isolated SQLite site. The provider setup
 * lives where a real user's does, in the isolated HOME: `~/.config/opencode/opencode.json` (provider
 * + `agent.build.steps`, OpenCode's own per-run step cap) and `~/.local/share/opencode/auth.json` (the
 * key, as `opencode auth login` stores it). Env vars cannot carry it: Jini's daemon passes agents only
 * an allowlist (PATH, HOME, ...), so OPENCODE_CONFIG_CONTENT / SUBQ_API_KEY never reached OpenCode and
 * every 12-17 run failed with "Model not found: subq/subq-savant-1.4". The runtime dir holding both
 * files is deleted by the cleanup reporter.
 *
 * `testMatch` is `.flow.ts` under `e2e/savant`, so no other config ever discovers these tests.
 */
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const MODEL = process.env.SAVANT_MODEL || "subq/subq-savant-1.4";
const [provider, ...modelParts] = MODEL.split("/");
const modelId = modelParts.join("/");
/** Write the OpenCode provider config and key into the isolated HOME the site server (and so every agent) uses. */
function withOpenCodeSetup(site: IsolatedJourneySite): IsolatedJourneySite {
  const home = path.join(site.runtimeDir, "home");
  const configDir = path.join(home, ".config", "opencode");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(path.join(configDir, "opencode.json"), JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    ...(provider === "subq" ? { provider: { subq: { npm: "@ai-sdk/openai-compatible", name: "SubQ",
      options: { baseURL: process.env.SUBQ_BASE_URL || "https://api.subq.ai/v1" }, models: { [modelId]: { name: modelId } } } } } : {}),
    // Shell off (J21): beside the open localhost owner API it can skip approval cards and read the key file.
    agent: { build: { steps: 25, tools: { bash: false } } },
  }));
  const key = process.env.SUBQ_API_KEY?.trim();
  if (provider === "subq" && key) {
    const dataDir = path.join(home, ".local", "share", "opencode");
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(path.join(dataDir, "auth.json"), JSON.stringify({ subq: { type: "api", key } }), { mode: 0o600 });
  }
  return site;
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
export default createIsolatedJourneySite({ suite: "journeys-savant" }, { database: "sqlite", runtime: "default" }).then(servedFromApi).then(withOpenCodeSetup).then((site) => defineConfig({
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
