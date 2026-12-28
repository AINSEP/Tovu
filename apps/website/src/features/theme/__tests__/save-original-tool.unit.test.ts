import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { ToolInputError } from "@jini-ai/core";

import type { ThemeToolDeps } from "../asset-operations.js";
import { buildThemeSaveOriginalRegistrations } from "../save-original-tool.js";
import { loadTheme } from "../theme.js";

test("saves a theme's files as its original once, and refuses to replace it", async (t) => {
  const themesDir = fs.mkdtempSync(path.join(os.tmpdir(), "save-original-tool-"));
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const dir = path.join(themesDir, "plain");
  fs.mkdirSync(path.join(dir, "pages"), { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({ id: "plain", name: "Plain", version: "1.0.0", tier: "static" }));
  fs.writeFileSync(path.join(dir, "pages", "index.html"), "<!doctype html><html><body>Home</body></html>");

  const [registration] = buildThemeSaveOriginalRegistrations({
    workspaceId: "ws-save-original", authorize: async () => ({ allowed: true, reason: "matched" }),
    themesDir, packageThemesDir: undefined, themes: [loadTheme({ themeDir: dir, id: "plain", source: "site" })],
  } as unknown as ThemeToolDeps);
  const call = () => registration!.handler(
    { executionId: "e1", principal: { id: "owner" }, run: { id: "r1" }, input: { themeId: "plain" }, signal: new AbortController().signal }, {});

  assert.deepEqual(await call(), { themeId: "plain", saved: true });
  await assert.rejects(call(), /already has a stored original/);
});

test("an unknown theme id is refused as a tool input error that names the discovered themes", async (t) => {
  const themesDir = fs.mkdtempSync(path.join(os.tmpdir(), "save-original-tool-"));
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const dir = path.join(themesDir, "plain");
  fs.mkdirSync(path.join(dir, "pages"), { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({ id: "plain", name: "Plain", version: "1.0.0", tier: "static" }));
  fs.writeFileSync(path.join(dir, "pages", "index.html"), "<!doctype html><html><body>Home</body></html>");

  const [registration] = buildThemeSaveOriginalRegistrations({
    workspaceId: "ws-save-original", authorize: async () => ({ allowed: true, reason: "matched" }),
    themesDir, packageThemesDir: undefined, themes: [loadTheme({ themeDir: dir, id: "plain", source: "site" })],
  } as unknown as ThemeToolDeps);

  await assert.rejects(
    registration!.handler({ executionId: "e1", principal: { id: "owner" }, run: { id: "r1" }, input: { themeId: "ghost" }, signal: new AbortController().signal }, {}),
    (error: unknown) => error instanceof ToolInputError && /theme 'ghost' was not found — discovered themes are: plain/.test(error.message),
  );
});
