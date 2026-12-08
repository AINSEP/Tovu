import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./_fixtures.js";
import { startFakeModelServer } from "../harness/fake-model-server.js";
import { configureScriptedByok, requestApi } from "../support/release-0113-fixtures.js";
import { createAdminChatDriver } from "../support/admin-chat-driver.js";
import { openByokModelMenu } from "../byok-model-field.js";
import { printSlowest, recordStartup } from "../support/startup-timing.mts";

const budget = 30_000;
const report = path.resolve(import.meta.dirname, "../../coverage/ai-startup-timing.json");
const model = "claude-cold-start-discovery";

test("cold admin startup stays within its API, browser request and UI budgets", async ({ page, request, journeySite }) => {
  test.skip(process.env.TOVU_AI_COLD_START !== "1", "requires a fresh measured boot");
  test.setTimeout(210_000);
  const fake = await startFakeModelServer("anthropic", { models: ["claude-journey-fake", model] });
  let restore: (() => Promise<void>) | undefined;
  let recorder: ReturnType<typeof recordStartup> | undefined;
  const errors: unknown[] = [];
  try {
    await expect.poll(() => JSON.parse(readFileSync(report, "utf8")).milestones[0].elapsedMs, { timeout: 3_000 }).not.toBeNull();
    restore = await configureScriptedByok({ api: requestApi({ request }), fake });
    recorder = recordStartup({ page, origin: journeySite.adminURL, file: report });
    const observe = async (name: string, action: () => Promise<number | void>) => {
      const start = performance.now();
      try { recorder?.mark(name, await action() ?? performance.now() - start); }
      catch (error) { errors.push(error); }
    };
    await observe("Admin first paint", async () => {
      await page.goto("/admin/", { waitUntil: "domcontentloaded", timeout: budget });
      let elapsed = 0;
      await expect.poll(async () => {
        elapsed = await page.evaluate(() => performance.getEntriesByName("first-paint")[0]?.startTime ?? 0);
        return elapsed;
      }, { timeout: budget }).toBeGreaterThan(0);
      return elapsed;
    });
    const chat = createAdminChatDriver({ page });
    await observe("Chat draft ready", async () => {
      await chat.open();
      await expect(chat.ui.composer).toBeEditable({ timeout: budget });
      await chat.ui.composer.fill("Synthetic startup draft", { timeout: budget });
      await expect(chat.ui.send).toBeEnabled({ timeout: budget });
    });
    await observe("Settings ready", async () => {
      await page.locator('a[href="/admin/settings"]').click({ timeout: budget });
      await expect(page.getByTestId("settings-dialog-nav-execution")).toBeEnabled({ timeout: budget });
    });
    await observe("Model list ready", async () => {
      await page.getByTestId("settings-dialog-nav-execution").click({ timeout: budget });
      await page.getByRole("tab", { name: "BYOK" }).click({ timeout: budget });
      const menu = await openByokModelMenu(page, { timeout: budget });
      await expect(menu.getByRole("option", { name: model, exact: true })).toBeVisible({ timeout: budget });
      expect(fake.allRequests().some(call => call.method === "GET" && new URL(call.url, fake.baseUrl).pathname.endsWith("/models"))).toBe(true);
      expect(fake.generationRequests()).toHaveLength(0);
    });
    await observe("Plugins ready", async () => {
      await page.keyboard.press("Escape");
      const plugins = page.locator('a[href="/admin/addons/plugins"]');
      if (!(await plugins.isVisible())) await page.getByRole("button", { name: "Add-Ons", exact: true }).click({ timeout: budget });
      await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/plugins") && response.ok(), { timeout: budget }),
        plugins.click({ timeout: budget }),
      ]);
      await expect(page.getByRole("heading", { name: "Plugins", exact: true })).toBeVisible({ timeout: budget });
    });
    await expect.poll(() => recorder?.pendingWithinBudget(), { timeout: budget + 1_000 }).toBe(0);
  } catch (error) { errors.push(error); }
  finally {
    if (recorder) for (const failure of recorder.save()) errors.push(new Error(failure));
    printSlowest(report);
    try { await restore?.(); } finally { await fake.close(); }
  }
  if (errors.length) throw new AggregateError(errors, errors.map(error => String(error)).join("\n"));
});
