import { defineConfig } from "@playwright/test";
import path from "node:path";
import desktopJourneys from "./playwright.desktop-journeys.config.js";
import { IS_PACKAGED_DESKTOP } from "./e2e/desktop/_app-target.js";

// Refuse before the inherited setup can build source assets: this witness measures a release.
if (!IS_PACKAGED_DESKTOP) throw new Error("Set TOVU_DESKTOP_E2E_APP to a packaged Tovu .app or its executable before profiling transcripts.");

export default defineConfig({
  ...desktopJourneys,
  testMatch: /long-transcript\.profile\.ts$/,
  timeout: 600_000,
  outputDir: path.resolve(import.meta.dirname, "test-results/desktop-transcript-profile"),
  reporter: [["list"], ["html", { outputFolder: path.resolve(import.meta.dirname, "playwright-report/desktop-transcript-profile"), open: "never" }]],
  // Tracing can retain the large DOM/payload and distort the renderer measurement.
  use: { trace: "off", screenshot: "off", video: "off" },
});
