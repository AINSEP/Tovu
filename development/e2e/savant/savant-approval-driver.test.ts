import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";
import { awaitRun, type Scenario } from "./savant-helpers.js";

test("Savant reports an approval click failure instead of waiting for the run deadline", async () => {
  const browser = await chromium.launch({
    executablePath: process.env.SAVANT_TEST_CHROMIUM,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div data-mcpui-host aria-label="Enable connection">
        <iframe srcdoc='<button disabled data-mcpui-action="confirm">Enable</button>'></iframe>
      </div>
      <div data-message-id="reply" data-agent-label="A reply from the assistant" data-run-status="running"></div>
    `);
    const scenario = { page, id: "04", cardsSeen: [] } as unknown as Scenario;

    await assert.rejects(
      awaitRun(scenario, new Set(), { timeoutMs: 1_000 }),
      /Could not click approval "Enable connection"/,
    );
  } finally {
    await browser.close();
  }
});
