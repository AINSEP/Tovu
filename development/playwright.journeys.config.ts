// @unrun: authored 2026-10-04 by an agent, NEVER EXECUTED; selectors and flows unverified.
import path from "node:path";
import { parseArgs } from "node:util";
import { defineConfig } from "@playwright/test";
import { createIsolatedJourneySite, isolatedJourneyWebServers } from "./e2e/support/isolated-journey-site.js";
import { CODEX_JOURNEY } from "./e2e/support/assistant-journey-state.js";

/**
 * @file Journeys config (E2E scope doc, `ADS-memory/.local-artifacts/e2e-scope/SCOPE.md` §4).
 *
 * Hermetic sites with seeded admin credentials, blanked vendor keys, and one login per site
 * reused through storageState. Media uses its own SQLite site so first-boot core transforms are
 * registered as in the shipped app; other journeys keep their existing database selection.
 * Boot code is shared with the live chat suite;
 * that suite selects SQLite and the real Claude Local CLI instead of the journeys' browser stubs.
 *
 * `testMatch` is anchored to `.journey.ts` on purpose: every older config matches an unanchored
 * `...\.spec\.ts` regex under `testDir: ./e2e`, so a journey must never end in `.spec.ts`.
 * The API serves the built admin on its own origin so login and browser requests use the actual
 * loopback listener authority. Media uses the helper's free-port selection.
 */
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const REAL_SERVICES = process.env.TOVU_E2E_REAL_SERVICES === "1";
// Parallel test-queue lanes each set their own port base and output folder so runs never collide.
const PORT_BASE = Number(process.env.TOVU_JOURNEY_PORT_BASE ?? 9100);
const LANE = process.env.TOVU_JOURNEY_LANE ? `-${process.env.TOVU_JOURNEY_LANE}` : "";
// Workers reload the config without the runner's file filters. Reuse its site selection.
function needsMediaSite(): boolean {
  if (process.env.TOVU_E2E_ISOLATED_JOURNEYS) return !!process.env.TOVU_E2E_ISOLATED_JOURNEYS_MEDIA;
  if (process.argv[2] !== "test") return true;
  try {
    const { positionals, values } = parseArgs({
      args: process.argv.slice(3), allowPositionals: true,
      options: { config: { type: "string" }, project: { type: "string", multiple: true },
        grep: { type: "string" }, headed: { type: "boolean" } },
    });
    if (values.project?.some((name) => name !== "chromium" && name !== "scripted-provider")) return true;
    // Playwright filters are regular expressions. Only narrow for simple filenames.
    const media = path.join(import.meta.dirname, "e2e/journeys/media.journey.ts");
    return !positionals.length || positionals.some((arg) =>
      !/^[\w.-]+\.journey\.ts$/.test(arg) || new RegExp(arg, "i").test(media));
  } catch {
    return true; // Let Playwright handle unfamiliar options with both projects available.
  }
}

const includeMedia = needsMediaSite();
// Keep the recorded trace on a source-only site that uses scripted replies when the main site uses
// live credentials, a local CLI, or a packaged runtime with tracing disabled.
const needsScriptedSite = CODEX_JOURNEY || REAL_SERVICES || Boolean(process.env.TOVU_E2E_PACKAGED_APP);
export default Promise.all([
  createIsolatedJourneySite(
    { suite: "journeys" }, { serveAdminFromApi: true, recordAssistantTrace: !needsScriptedSite, ports: { api: PORT_BASE + 1, admin: PORT_BASE + 2, daemon: PORT_BASE + 3 },
      ...(CODEX_JOURNEY ? { database: "sqlite", runtime: "local-cli" } as const : {}) },
  ),
  includeMedia ? createIsolatedJourneySite({ suite: "journeys-media" }, { database: "sqlite", serveAdminFromApi: true }) : undefined,
  needsScriptedSite ? createIsolatedJourneySite({ suite: "journeys-scripted-provider" }, {
    serveAdminFromApi: true, recordAssistantTrace: true, usePackagedServer: false,
  }) : undefined,
]).then(([site, mediaSite, separateScriptedSite]) => defineConfig({
  testDir: "./e2e/journeys",
  testMatch: /\.journey\.ts$/,
  // Live paths are never discovered by a default web run, even in mixed offline files.
  grepInvert: REAL_SERVICES ? undefined : /@live|@real-service/,
  globalSetup: "./e2e/journeys/journeys.globalSetup.ts",
  metadata: { isolatedJourneySite: site },
  timeout: 90_000,
  expect: {
    timeout: 15_000,
    toHaveScreenshot: { animations: "disabled", caret: "hide", maxDiffPixelRatio: 0.001 },
  },
  // One worker: serial journeys and the LOGIN_STRICT limiter (10 logins / 60s / IP).
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}-{projectName}-{platform}{ext}",
  outputDir: path.join(REPO_ROOT, `development/test-results/journeys${LANE}`),
  reporter: [
    ["list"],
    ["html", { outputFolder: path.join(REPO_ROOT, "development/playwright-report/journeys"), open: "never" }],
    ["./e2e/support/journey-site-cleanup-reporter.ts", { sites: [site, mediaSite, separateScriptedSite].filter(Boolean) }],
  ],
  use: journeyBrowserOptions(site),
  projects: [
    {
      name: "chromium", testIgnore: /(?:^|\/)(?:media\.journey|admin-visual\.pins\.journey)\.ts$/,
      grepInvert: REAL_SERVICES ? /@real-service|@scripted-provider/ : /@live|@real-service|@scripted-provider/,
    },
    // Real-service pins type real API keys/tokens into the page. trace/screenshot/video are
    // worker-scoped, so a describe-level `test.use` cannot turn them off; this project does.
    ...(REAL_SERVICES ? [{
      name: "real-service", testIgnore: /(?:^|\/)(?:media\.journey|admin-visual\.pins\.journey)\.ts$/,
      grep: /@real-service/, use: { trace: "off" as const, screenshot: "off" as const, video: "off" as const },
    }] : []),
    ...(mediaSite ? [{
      name: "chromium-media", testMatch: /(?:^|\/)media\.journey\.ts$/,
      metadata: { isolatedJourneySite: mediaSite },
      use: { baseURL: mediaSite.adminURL, storageState: mediaSite.storageState },
      // Keep the established media screenshot paths when selecting a separate project.
      snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}-chromium-{platform}{ext}",
    }] : []),
    // Preserve the old visual regression matrix without running every web journey three times.
    ...[
      { name: "desktop", viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false },
      { name: "tablet", viewport: { width: 834, height: 1112 }, isMobile: false, hasTouch: false },
      { name: "mobile", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
    ].map(({ name, ...use }) => ({ name, testMatch: /(?:^|\/)admin-visual\.pins\.journey\.ts$/, use })),
    {
      name: "scripted-provider", testMatch: /(?:^|\/)assistant-tool-call\.journey\.ts$/,
      grep: /@scripted-provider/,
      metadata: { isolatedJourneySite: separateScriptedSite ?? site },
      use: journeyBrowserOptions(separateScriptedSite ?? site),
    },
  ],
  webServer: [
    ...isolatedJourneyWebServers({ site }, { buildSiteChat: !site.packaged }),
    ...(mediaSite ? isolatedJourneyWebServers({ site: mediaSite }) : []),
    ...(separateScriptedSite ? isolatedJourneyWebServers({ site: separateScriptedSite }, { buildSiteChat: true }) : []),
  ],
}));

function journeyBrowserOptions(site: Awaited<ReturnType<typeof createIsolatedJourneySite>>) : NonNullable<Parameters<typeof defineConfig>[0]["use"]> {
  return {
    baseURL: site.adminURL,
    storageState: site.storageState,
    browserName: "chromium",
    locale: "en-US",
    timezoneId: "UTC",
    colorScheme: "light",
    viewport: { width: 1440, height: 900 },
    headless: true,
    launchOptions: { slowMo: Number(process.env.TOVU_E2E_SLOWMO ?? 0) },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  };
}

