import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e/desktop-renderer",
  outputDir: "./test-results/desktop-renderer",
  reporter: "list",
  use: {
    browserName: "chromium",
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
});
