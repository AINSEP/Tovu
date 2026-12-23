import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import type { ToolExecutionContext } from "@jini-ai/core";

import { discoverAllBuiltInThemes } from "../theme-discovery.js";
import { buildThemesRegistrations } from "../tool-registrations.js";
import { type ThemeToolDeps } from "../asset-operations.js";

/**
 * @file bug#1101: a whole-file theme write took no version, so it silently replaced an edit a
 * person saved after the assistant read the file. The optional `expectedHash` closes that.
 */

function fixture(t: TestContext) {
  const themesDir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-theme-stale-"));
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const dir = path.join(themesDir, "ground");
  fs.mkdirSync(path.join(dir, "templates"), { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({ id: "ground", name: "Ground", version: "1.0.0", tier: "declarative", engine: 1 }));
  fs.writeFileSync(path.join(dir, "tokens.json"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, "templates", "home.json"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, "templates", "entry.json"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, "theme.css"), "body{color:#111111}\n", "utf8");
  const deps: ThemeToolDeps = {
    workspaceId: "ws-theme-stale",
    resolveActiveThemeId: async () => "",
    authorize: async () => ({ allowed: true, reason: "matched" }),
    themes: discoverAllBuiltInThemes({ dir: themesDir, source: "site" }),
    themesDir,
  };
  const registrations = buildThemesRegistrations(deps);
  const call = async (id: string, input: Record<string, unknown>) => {
    const ctx: ToolExecutionContext = { executionId: "exec-1", principal: { id: "owner-1" }, run: { id: "run-1" }, input, signal: new AbortController().signal };
    const tool = registrations.find((r) => r.descriptor.id === id);
    assert.ok(tool, `${id} is registered`);
    return await tool.handler(ctx, {}) as { contentHash: string };
  };
  return { call, file: path.join(dir, "theme.css") };
}

const TARGET = { themeId: "ground", path: "theme.css" };

test("a write carrying the hash the assistant read succeeds, and returns the hash for the next write", async (t) => {
  const { call, file } = fixture(t);
  const read = await call("theme_read_file", TARGET);
  const first = await call("theme_write_file", { ...TARGET, content: "body{color:#222222}\n", expectedHash: read.contentHash });
  await call("theme_write_file", { ...TARGET, content: "body{color:#333333}\n", expectedHash: first.contentHash });
  assert.equal(fs.readFileSync(file, "utf8"), "body{color:#333333}\n");
});

test("a write is refused when the file was saved after the assistant read it", async (t) => {
  const { call, file } = fixture(t);
  const read = await call("theme_read_file", TARGET);
  fs.writeFileSync(file, "body{color:#abcdef}\n", "utf8");
  await assert.rejects(
    () => call("theme_write_file", { ...TARGET, content: "body{color:#222222}\n", expectedHash: read.contentHash }),
    /nothing was written.*theme_read_file/s,
  );
  assert.equal(fs.readFileSync(file, "utf8"), "body{color:#abcdef}\n");
});

test("a write is refused when the file was removed after the assistant read it", async (t) => {
  const { call, file } = fixture(t);
  const read = await call("theme_read_file", TARGET);
  fs.rmSync(file);
  await assert.rejects(
    () => call("theme_write_file", { ...TARGET, content: "body{}\n", expectedHash: read.contentHash }),
    /nothing was written/,
  );
  assert.equal(fs.existsSync(file), false);
});

test("an edit returns the hash of the edited file, so a following write is not refused", async (t) => {
  const { call } = fixture(t);
  const edited = await call("theme_edit_file", { ...TARGET, oldString: "#111111", newString: "#444444" });
  await call("theme_write_file", { ...TARGET, content: "body{}\n", expectedHash: edited.contentHash });
});
