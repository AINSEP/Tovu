import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ToolInputError, type ToolExecutionContext } from "@jini-ai/core";
import { deriveContentReadRegistrations } from "#src/assistant/content-read-tool";
import { buildThemesRegistrations } from "../tool-registrations.js";
import { type ThemeToolDeps } from "../asset-operations.js";
import { loadTheme } from "../theme.js";
import { theme_list_page_publications } from "../theme-read-tools.js";

test("theme publication card lists only candidates, reads fresh disk state and defaults unpublished", async t => {
  const themesDir = fs.mkdtempSync(path.join(os.tmpdir(), "gapa-publication-"));
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const dir = path.join(themesDir, "plain");
  fs.mkdirSync(dir);
  const manifest = { id: "plain", name: "Plain", version: "1.0.0", tier: "static", templates: ["shell.html"] };
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify(manifest));
  fs.mkdirSync(path.join(dir, "pages"));
  for (const page of ["index", "404", "about", "pricing", "shell"]) fs.writeFileSync(path.join(dir, "pages", `${page}.html`), "<!doctype html><html><body>Page</body></html>");
  const deps = { workspaceId: "ws", themesDir, themes: [loadTheme({ themeDir: dir, id: "plain", source: "site" })],
    authorize: async () => ({ allowed: true, reason: "matched" }) } as unknown as ThemeToolDeps;
  const card = () => deriveContentReadRegistrations({ sourceRegistrations: buildThemesRegistrations(deps) }).find(r => r.descriptor.id === "content_read.theme_page_publication")!;
  assert.ok(card());
  assert.deepEqual((card().descriptor.inputSchema as { required: string[] }).required, ["themeId"], "themeId is required for both list and read-one; page is optional");
  const ctx = (input: unknown) => ({ input, principal: { id: "owner" } } as ToolExecutionContext);
  assert.deepEqual(await card().handler(ctx({ themeId: "plain" })), { pages: [
    { themeId: "plain", page: "about", published: false }, { themeId: "plain", page: "pricing", published: false },
  ] });
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({ ...manifest, publishedPages: ["about"] }));
  assert.deepEqual(await card().handler(ctx({ themeId: "plain", page: "about" })), { pages: [{ themeId: "plain", page: "about", published: true }] });
  // why: N2 (27264f16) made `id` the canonical card selector (legacy `page` is an alias), so the hint names `id`.
  await assert.rejects(card().handler(ctx({ themeId: "plain", page: "shell" })), { message: "theme_page_publication 'shell' was not found — call content_read.theme_page_publication without id to list valid ids" });
  await assert.rejects(card().handler(ctx({ themeId: "missing" })), ToolInputError);
  deps.authorize = async () => ({ allowed: false, reason: "denied" });
  await assert.rejects(card().handler(ctx({ themeId: "plain" })), { message: "principal 'owner' is not authorized for 'theme.set' (denied)" });
});

test("publication reads reject unknown themes and a theme whose disk tier is no longer static", async t => {
  const themesDir = fs.mkdtempSync(path.join(os.tmpdir(), "publication-tier-"));
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const dir = path.join(themesDir, "changed");
  fs.mkdirSync(path.join(dir, "pages"), { recursive: true });
  fs.writeFileSync(path.join(dir, "tokens.json"), "{}");
  fs.writeFileSync(path.join(dir, "pages/index.html"), "<html>Home</html>");
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({ id: "changed", tier: "static" }));
  const calls: unknown[] = [];
  const deps: ThemeToolDeps = {
    themesDir, themes: [loadTheme({ themeDir: dir, id: "changed", source: "site" }, { packageThemesDir: null })],
    workspaceId: "publication-workspace", resolveActiveThemeId: async () => "",
    authorize: async request => { calls.push(request); return { allowed: true, reason: "matched" }; },
  };
  const ctx: ToolExecutionContext = { executionId: "publication", principal: { id: "reader" }, run: { id: "run" },
    input: { themeId: "missing" }, signal: new AbortController().signal };
  await assert.rejects(theme_list_page_publications(deps, ctx), (error: unknown) => error instanceof ToolInputError &&
    error.message === "theme 'missing' was not found. Use content_read.theme to find a theme id.");
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({ id: "changed", tier: "declarative" }));
  await assert.rejects(theme_list_page_publications(deps, { ...ctx, input: { themeId: "changed" } }),
    (error: unknown) => error instanceof ToolInputError &&
      error.message === "theme 'changed' is tier 'declarative' — publish state only applies to static-tier themes");
  assert.deepEqual(calls, [
    { principalId: "reader", permission: "theme.set", workspaceId: "publication-workspace", entityType: "theme", entityId: "missing" },
    { principalId: "reader", permission: "theme.set", workspaceId: "publication-workspace", entityType: "theme", entityId: "changed" },
  ]);
  assert.equal(deps.themes[0]?.manifest.tier, "static", "the test must require a fresh disk read to observe the tier change");
});
