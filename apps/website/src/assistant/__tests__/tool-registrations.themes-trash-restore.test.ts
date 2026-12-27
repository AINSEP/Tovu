import { buildConfirmedAssistantToolRegistrations } from "./fixtures/confirmed-registrations.js";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";

import type { ToolExecutionContext, ToolRegistration } from "@jini-ai/core";

import { discoverAllBuiltInThemes } from "../../features/theme/index.js";
import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import type { UIResource } from "@jini-ai/core/contracts/site/protocol-mcp-ui";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { type RegistryDepsWithoutLimiter, toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";

import { contributeThemesTools } from "../../features/theme/tool-registrations.js";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};


contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeThemesTools() });

/**
 * @file `theme_trash_file` / `theme_restore_trashed_file` — the owner-approved soft-delete pair
 * (2026-08-30) standing in for the `theme_delete_file` hard delete that stays permanently excluded
 * from the agent catalog (see `agent-tools.ts`'s own header and the certified
 * `tool-registrations.themes.test.ts` exclusion test, both untouched by this feature).
 *
 * Covers what `theme_write_file`/`theme_rename_file`'s own suites do not: the trash round-trip
 * (trash -> hidden from listing -> restore -> visible again, theme stays valid throughout), the
 * shared `validateFileIdentityChange` refusals applied under the `"trashed"` action (required file,
 * script/other identity lock), the collision-free-by-construction trash destination, and the direct
 * write-into-`.trash/` refusal on `theme_write_file`/`theme_edit_file`/`theme_rename_file`.
 *
 * 2026-09-08: `theme_trash_file` now raises a confirmation dialog before writing (ADS-memory/reports/
 * 2026-09-08-delete-confirmation-build.md) — every call site here that uses it purely as SETUP (to
 * get a trashed file into place) goes through `trashFile()` below, which raises the dialog and
 * immediately confirms it, standing in for the human's click. The confirmation gate itself — the
 * dialog appearing, parking, cancel, fail-closed decision, no-emitSurface refusal — is certified by
 * the dedicated section at the bottom of this file, not re-derived at every setup call site.
 */

const WORKSPACE_ID = "ws-themes-trash-restore";
const PRINCIPAL_ID = "principal-under-test";

const STATIC_MANIFEST = JSON.stringify({ id: "plain", name: "Plain", version: "1.0.0", tier: "static", engine: 1 }, null, 2);

function makeThemesRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-themes-trash-restore-"));
  const dir = path.join(root, "plain");
  fs.mkdirSync(path.join(dir, "pages"), { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), STATIC_MANIFEST, "utf8");
  fs.writeFileSync(path.join(dir, "tokens.json"), '{"--ink":"#000"}', "utf8");
  fs.writeFileSync(path.join(dir, "pages", "index.html"), "<html><body>x</body></html>", "utf8");
  fs.writeFileSync(path.join(dir, "styles.css"), "body{margin:0}", "utf8");
  fs.writeFileSync(path.join(dir, "main.js"), "console.log('hi')", "utf8");
  fs.writeFileSync(path.join(dir, "NOTES.md"), "# notes", "utf8");
  return root;
}

function fakeRouteDeps(options: { allow?: boolean } = {}) {
  const allow = options.allow ?? true;
  const themesDir = makeThemesRoot();
  const authorize = async () => (allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" });
  const deps = {
    workspaceId: WORKSPACE_ID,
    themes: discoverAllBuiltInThemes({ dir: themesDir, source: "built-in" }),
    themesDir,
    authorize,
  };
  return { deps: deps as unknown as RegistryDepsWithoutLimiter, themesDir };
}

function executionContext(input: Record<string, unknown> | undefined): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function wired(deps: RegistryDepsWithoutLimiter, toolId: string): ToolRegistration {
  const found = buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), options: { contributions } }).find((r) => r.descriptor.id === toolId);
  assert.ok(found, `expected '${toolId}' to be wired`);
  return found;
}

/**
 * Raises `theme_trash_file`'s confirmation dialog against ONE explicit store and immediately
 * confirms it, standing in for the human's click — for call sites that only need a file trashed as
 * setup for something else, not to certify the gate itself (that is this file's own dedicated
 * section at the bottom). `wired()` above builds a FRESH `buildAssistantToolRegistrations` (and so a
 * fresh, unshared `SurfaceExchangeStore`) on every call, which cannot answer a dialog it did not
 * itself open — this helper builds against one store passed in (or a fresh one) so the raise-then-
 * confirm round trip lands on the same exchange.
 */
async function trashFile(deps: RegistryDepsWithoutLimiter, input: Record<string, unknown>, surfaceExchanges: SurfaceExchangeStore = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" })): Promise<unknown> {
  const trashTool = buildConfirmedAssistantToolRegistrations({ routeDeps: toAssistantRegistryDeps({ routeDeps: deps }), surfaces: { surfaceExchanges }, options: { contributions } }).find((r) => r.descriptor.id === "theme_trash_file");
  assert.ok(trashTool, "expected 'theme_trash_file' to be wired");
  return trashTool.handler(executionContext(input));
}

function existsInTheme(themesDir: string, relativePath: string): boolean {
  return fs.existsSync(path.join(themesDir, "plain", relativePath));
}

async function listFiles(deps: RegistryDepsWithoutLimiter, options: { includeTrash?: boolean } = {}): Promise<string[]> {
  const result = (await wired(deps, "theme_list_files").handler(
    executionContext({ themeId: "plain", ...(options.includeTrash ? { includeTrash: true } : {}) })
  )) as { files: string[] };
  return result.files;
}

// ---------------------------------------------------------------------------
// theme_trash_file — the round trip and its refusals (post-confirmation)
// ---------------------------------------------------------------------------

test("theme_trash_file moves the file into .trash/, leaving the theme valid and the file gone from the default listing", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const before = fs.readFileSync(path.join(themesDir, "plain", "styles.css"), "utf8");

  const result = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as {
    path: string;
    trashedPath: string;
    status: string;
    note: string;
  };

  assert.equal(result.path, "styles.css");
  assert.match(result.trashedPath, /^\.trash\/\d+\/styles\.css$/);
  assert.equal(result.status, "valid");
  assert.match(result.note, /Moved to the theme's trash; restore with theme_restore_trashed_file/);
  assert.equal(existsInTheme(themesDir, "styles.css"), false, "the original path must be empty");
  assert.equal(existsInTheme(themesDir, result.trashedPath), true, "the bytes must exist at the trashed path");
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", result.trashedPath), "utf8"), before, "trashing must not alter the bytes");

  const files = await listFiles(deps);
  assert.equal(files.includes("styles.css"), false);
  assert.equal(files.some((f) => f.startsWith(".trash/")), false, "trashed paths must not surface in the default listing");
});

test("theme_trash_file refuses a required file (theme.json) — it would still drop the theme to invalid", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  await assert.rejects(() => trashFile(deps, { themeId: "plain", path: "theme.json" }), /cannot be trashed/);
  assert.equal(existsInTheme(themesDir, "theme.json"), true);
});

test("theme_trash_file refuses a script (.js) file — the owner's own words: scripts remain un-trashable by an agent", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  await assert.rejects(() => trashFile(deps, { themeId: "plain", path: "main.js" }), /read-only in Explore and cannot be trashed/);
  assert.equal(existsInTheme(themesDir, "main.js"), true);
});

test("theme_trash_file removes a script added after the theme's original, once nothing refers to it", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  // The stored original holds main.js, so only the later extra.js counts as added.
  fs.cpSync(path.join(themesDir, "plain"), path.join(themesDir, "__original-themes__", "static", "plain"), { recursive: true });
  const themeDir = path.join(themesDir, "plain");
  fs.mkdirSync(path.join(themeDir, "scripts"));
  fs.writeFileSync(path.join(themeDir, "scripts", "extra.js"), "console.log('extra')", "utf8");
  const page = path.join(themeDir, "pages", "index.html");
  fs.writeFileSync(page, '<html><body><script src="../scripts/extra.js"></script></body></html>', "utf8");

  await assert.rejects(() => trashFile(deps, { themeId: "plain", path: "scripts/extra.js" }), /while pages\/index\.html still refers to it/);
  await assert.rejects(() => trashFile(deps, { themeId: "plain", path: "main.js" }), /read-only in Explore and cannot be trashed/);

  fs.writeFileSync(page, "<html><body>x</body></html>", "utf8");
  await trashFile(deps, { themeId: "plain", path: "scripts/extra.js" });
  assert.equal(existsInTheme(themesDir, "scripts/extra.js"), false);
});

test("theme_trash_file refuses an 'other'-group file (.md), the same as rename would", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  await assert.rejects(() => trashFile(deps, { themeId: "plain", path: "NOTES.md" }), /read-only in Explore and cannot be trashed/);
  assert.equal(existsInTheme(themesDir, "NOTES.md"), true);
});

test("theme_trash_file refuses a path that is already inside .trash/", async () => {
  const { deps } = fakeRouteDeps();
  const first = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };

  await assert.rejects(() => trashFile(deps, { themeId: "plain", path: first.trashedPath }), /moved to the theme's trash; restore with theme_restore_trashed_file/);
});

test("trashing two different files that once shared a path never collides — each trash op gets its own timestamp folder", async (t) => {
  const { deps, themesDir } = fakeRouteDeps();
  t.mock.method(Date, "now", () => 1_790_000_000_000);
  const firstBytes = fs.readFileSync(path.join(themesDir, "plain", "styles.css"), "utf8");
  const firstTrash = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };

  // A NEW styles.css now occupies the original path — trashing IT must not collide with the first.
  fs.writeFileSync(path.join(themesDir, "plain", "styles.css"), "body{color:blue}", "utf8");
  const secondTrash = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };

  assert.notEqual(firstTrash.trashedPath, secondTrash.trashedPath);
  assert.equal(existsInTheme(themesDir, firstTrash.trashedPath), true, "the first trashed copy must survive the second trash");
  assert.equal(existsInTheme(themesDir, secondTrash.trashedPath), true);
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", firstTrash.trashedPath), "utf8"), firstBytes);
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", secondTrash.trashedPath), "utf8"), "body{color:blue}");
});

test("theme_trash_file refuses when authorize() denies, and never touches disk after policy approval", async () => {
  const { deps, themesDir } = fakeRouteDeps({ allow: false });
  await assert.rejects(
    () => wired(deps, "theme_trash_file").handler(executionContext({ themeId: "plain", path: "styles.css" })),
    /not authorized/
  );
  assert.equal(existsInTheme(themesDir, "styles.css"), true);
});

// ---------------------------------------------------------------------------
// theme_list_files: includeTrash
// ---------------------------------------------------------------------------

test("theme_list_files hides trashed paths by default, and shows them with includeTrash: true", async () => {
  const { deps } = fakeRouteDeps();
  const trashed = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };

  const hidden = await listFiles(deps);
  assert.equal(hidden.includes(trashed.trashedPath), false);

  const shown = await listFiles(deps, { includeTrash: true });
  assert.equal(shown.includes(trashed.trashedPath), true);
});

// ---------------------------------------------------------------------------
// theme_restore_trashed_file
// ---------------------------------------------------------------------------

test("restoring a nested file removes empty ancestors through its batch but keeps .trash and other batches", async (t) => {
  const { deps, themesDir } = fakeRouteDeps();
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const themeDir = path.join(themesDir, "plain");
  const relativePath = "render/pages/about.html";
  fs.mkdirSync(path.dirname(path.join(themeDir, relativePath)), { recursive: true });
  fs.writeFileSync(path.join(themeDir, "theme.json"), JSON.stringify({ ...JSON.parse(STATIC_MANIFEST), apiVersion: 2 }));
  fs.copyFileSync(path.join(themeDir, "pages/index.html"), path.join(themeDir, "render/pages/index.html"));
  fs.writeFileSync(path.join(themeDir, relativePath), "<p>About us</p>");
  deps.themes.splice(0, deps.themes.length, ...discoverAllBuiltInThemes({ dir: themesDir, source: "built-in" }));
  const other = await trashFile(deps, { themeId: "plain", path: "styles.css" }) as { trashedPath: string };
  const trashed = await trashFile(deps, { themeId: "plain", path: relativePath }) as { trashedPath: string };

  await wired(deps, "theme_restore_trashed_file").handler(executionContext({ themeId: "plain", trashedPath: trashed.trashedPath }));

  assert.equal(fs.readFileSync(path.join(themeDir, relativePath), "utf8"), "<p>About us</p>");
  const batch = trashed.trashedPath.split("/").slice(0, 2).join("/");
  assert.equal(existsInTheme(themesDir, batch), false, "empty batch and nested ancestors must be removed");
  assert.equal(existsInTheme(themesDir, other.trashedPath), true, "other trash batches must survive");
  await wired(deps, "theme_restore_trashed_file").handler(executionContext({ themeId: "plain", trashedPath: other.trashedPath }));
  assert.deepEqual(fs.readdirSync(path.join(themeDir, ".trash")), [], ".trash itself must survive the last restore");
  assert.equal(fs.existsSync(path.join(themeDir, "theme.json")), true);
});

test("restore prunes only empty parents and preserves other files in the same batch", async (t) => {
  const { deps, themesDir } = fakeRouteDeps();
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const trashed = await trashFile(deps, { themeId: "plain", path: "styles.css" }) as { trashedPath: string };
  const sibling = path.join(themesDir, "plain", path.dirname(trashed.trashedPath), "keep.css");
  fs.writeFileSync(sibling, "body{color:red}");

  await wired(deps, "theme_restore_trashed_file").handler(executionContext({ themeId: "plain", trashedPath: trashed.trashedPath, restoreTo: "restored.css" }));

  assert.equal(fs.readFileSync(sibling, "utf8"), "body{color:red}");
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", "restored.css"), "utf8"), "body{margin:0}");
});

test("restore tolerates a parent already removed by another restore", async (t) => {
  const { deps, themesDir } = fakeRouteDeps();
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const trashed = await trashFile(deps, { themeId: "plain", path: "styles.css" }) as { trashedPath: string };
  const removeDirectory = fs.rmdirSync;
  const removal = t.mock.method(fs, "rmdirSync", (directory: fs.PathLike) => {
    removeDirectory(directory);
    throw Object.assign(new Error("already removed"), { code: "ENOENT" });
  });
  // Keep the builtin's named ESM import wired to this filesystem fault injection.
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const restored = await wired(deps, "theme_restore_trashed_file").handler(executionContext({ themeId: "plain", trashedPath: trashed.trashedPath })) as { path: string };

  assert.equal(restored.path, "styles.css");
  assert.equal(removal.mock.callCount(), 1);
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", "styles.css"), "utf8"), "body{margin:0}");
  assert.deepEqual(fs.readdirSync(path.join(themesDir, "plain", ".trash")), []);
});

test("restore preserves an occupied batch when the filesystem reports EEXIST", async (t) => {
  const { deps, themesDir } = fakeRouteDeps();
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const trashed = await trashFile(deps, { themeId: "plain", path: "styles.css" }) as { trashedPath: string };
  const sibling = path.join(themesDir, "plain", path.dirname(trashed.trashedPath), "keep.css");
  fs.writeFileSync(sibling, "keep");
  const removal = t.mock.method(fs, "rmdirSync", () => { throw Object.assign(new Error("occupied"), { code: "EEXIST" }); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  await wired(deps, "theme_restore_trashed_file").handler(executionContext({ themeId: "plain", trashedPath: trashed.trashedPath }));

  assert.equal(fs.readFileSync(sibling, "utf8"), "keep");
  assert.equal(removal.mock.callCount(), 1);
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", "styles.css"), "utf8"), "body{margin:0}");
});

test("restore reports unexpected parent cleanup errors instead of swallowing them", async (t) => {
  const { deps, themesDir } = fakeRouteDeps();
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const trashed = await trashFile(deps, { themeId: "plain", path: "styles.css" }) as { trashedPath: string };
  const removal = t.mock.method(fs, "rmdirSync", () => { throw Object.assign(new Error("cleanup denied"), { code: "EACCES" }); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  await assert.rejects(
    () => wired(deps, "theme_restore_trashed_file").handler(executionContext({ themeId: "plain", trashedPath: trashed.trashedPath })),
    /cleanup denied/,
  );
  assert.equal(removal.mock.callCount(), 1);
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", "styles.css"), "utf8"), "body{margin:0}");
  assert.equal(existsInTheme(themesDir, trashed.trashedPath), false, "the restored bytes must survive a cleanup failure");
});

test("theme_restore_trashed_file restores a trashed file to its original path by default", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const before = fs.readFileSync(path.join(themesDir, "plain", "styles.css"), "utf8");
  const trashed = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };

  const restored = (await wired(deps, "theme_restore_trashed_file").handler(
    executionContext({ themeId: "plain", trashedPath: trashed.trashedPath })
  )) as { path: string; restoredFrom: string; status: string };

  assert.equal(restored.path, "styles.css");
  assert.equal(restored.restoredFrom, trashed.trashedPath);
  assert.equal(restored.status, "valid");
  assert.equal(existsInTheme(themesDir, trashed.trashedPath), false);
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", "styles.css"), "utf8"), before);
  assert.equal((await listFiles(deps)).includes("styles.css"), true);
});

test("an image over 1 MB trashes and restores byte for byte -- the 1 MB text-read limit does not apply to either move", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const bytes = Buffer.concat([signature, Buffer.alloc(1_200_000).map((_, i) => i % 256)]);
  fs.mkdirSync(path.join(themesDir, "plain", "assets"), { recursive: true });
  fs.writeFileSync(path.join(themesDir, "plain", "assets", "hero.png"), bytes);

  const trashed = (await trashFile(deps, { themeId: "plain", path: "assets/hero.png" })) as { trashedPath: string };
  assert.match(trashed.trashedPath, /^\.trash\/\d+\/assets\/hero\.png$/);
  assert.ok(fs.readFileSync(path.join(themesDir, "plain", trashed.trashedPath)).equals(bytes), "trashing must not alter the bytes");
  assert.equal(existsInTheme(themesDir, "assets/hero.png"), false);

  const restored = (await wired(deps, "theme_restore_trashed_file").handler(
    executionContext({ themeId: "plain", trashedPath: trashed.trashedPath })
  )) as { path: string };
  assert.equal(restored.path, "assets/hero.png");
  assert.ok(fs.readFileSync(path.join(themesDir, "plain", "assets", "hero.png")).equals(bytes), "restoring must not alter the bytes");
  assert.equal(existsInTheme(themesDir, trashed.trashedPath), false);
});

test("theme_restore_trashed_file honors an explicit restoreTo, different from the original path", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const trashed = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };

  const restored = (await wired(deps, "theme_restore_trashed_file").handler(
    executionContext({ themeId: "plain", trashedPath: trashed.trashedPath, restoreTo: "restored-styles.css" })
  )) as { path: string };

  assert.equal(restored.path, "restored-styles.css");
  assert.equal(existsInTheme(themesDir, "restored-styles.css"), true);
  assert.equal(existsInTheme(themesDir, "styles.css"), false, "the original path is untouched by an explicit restoreTo");
});

test("theme_restore_trashed_file refuses an explicit restoreTo that names a location back inside .trash/", async () => {
  const { deps } = fakeRouteDeps();
  const trashed = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };

  await assert.rejects(
    () =>
      wired(deps, "theme_restore_trashed_file").handler(
        executionContext({ themeId: "plain", trashedPath: trashed.trashedPath, restoreTo: ".trash/1/b.css" })
      ),
    /is inside the trash and cannot be written to directly/
  );
});

test("theme_restore_trashed_file refuses a trashedPath that theme_trash_file never produced", async () => {
  const { deps } = fakeRouteDeps();
  await assert.rejects(
    () => wired(deps, "theme_restore_trashed_file").handler(executionContext({ themeId: "plain", trashedPath: "styles.css" })),
    /ever produced/
  );
});

test("theme_restore_trashed_file refuses a trashedPath that does not exist in this theme's trash", async () => {
  const { deps } = fakeRouteDeps();
  await assert.rejects(
    () =>
      wired(deps, "theme_restore_trashed_file").handler(
        executionContext({ themeId: "plain", trashedPath: ".trash/999999999999/styles.css" })
      ),
    /does not exist in this theme's trash/
  );
});

test("theme_restore_trashed_file refuses when the default (original) destination is already occupied", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const trashed = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };
  const trashedBytes = fs.readFileSync(path.join(themesDir, "plain", trashed.trashedPath));
  // A new file now sits at the original path.
  fs.writeFileSync(path.join(themesDir, "plain", "styles.css"), "body{color:green}", "utf8");

  await assert.rejects(
    () => wired(deps, "theme_restore_trashed_file").handler(executionContext({ themeId: "plain", trashedPath: trashed.trashedPath })),
    /already exists in this theme/
  );
  assert.equal(fs.readFileSync(path.join(themesDir, "plain", "styles.css"), "utf8"), "body{color:green}");
  assert.deepEqual(fs.readFileSync(path.join(themesDir, "plain", trashed.trashedPath)), trashedBytes);
});

test("theme_restore_trashed_file refuses when an explicit restoreTo is already occupied", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const trashed = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };
  const trashedBytes = fs.readFileSync(path.join(themesDir, "plain", trashed.trashedPath));
  const destinationBytes = fs.readFileSync(path.join(themesDir, "plain", "tokens.json"));
  await assert.rejects(
    () =>
      wired(deps, "theme_restore_trashed_file").handler(
        executionContext({ themeId: "plain", trashedPath: trashed.trashedPath, restoreTo: "tokens.json" })
      ),
    /already exists in this theme/
  );
  assert.deepEqual(fs.readFileSync(path.join(themesDir, "plain", "tokens.json")), destinationBytes);
  assert.deepEqual(fs.readFileSync(path.join(themesDir, "plain", trashed.trashedPath)), trashedBytes);
});

test("theme_restore_trashed_file refuses when authorize() denies, and never touches disk", async () => {
  const { deps } = fakeRouteDeps({ allow: false });
  await assert.rejects(
    () =>
      wired(deps, "theme_restore_trashed_file").handler(
        executionContext({ themeId: "plain", trashedPath: ".trash/1/styles.css" })
      ),
    /not authorized/
  );
});

// ---------------------------------------------------------------------------
// Trash is an audited path: every other write/rename tool refuses to touch it directly.
// ---------------------------------------------------------------------------

test("theme_write_file and theme_edit_file refuse writing directly into .trash/ — restore is the only door back out", async () => {
  const { deps } = fakeRouteDeps();
  const trashed = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };

  await assert.rejects(
    () => wired(deps, "theme_write_file").handler(executionContext({ themeId: "plain", path: trashed.trashedPath, content: "x" })),
    /cannot be written to directly/
  );
  await assert.rejects(
    () =>
      wired(deps, "theme_edit_file").handler(
        executionContext({ themeId: "plain", path: trashed.trashedPath, oldString: "margin:0", newString: "margin:1px" })
      ),
    /cannot be written to directly/
  );
});

test("theme_rename_file refuses a path already inside .trash/ — restore it first", async () => {
  const { deps } = fakeRouteDeps();
  const trashed = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };

  await assert.rejects(
    () => wired(deps, "theme_rename_file").handler(executionContext({ themeId: "plain", path: trashed.trashedPath, name: "renamed.css" })),
    /restore it first/
  );
});

test("a trash-then-restore round trip refreshes the live routeDeps.themes entry throughout", async () => {
  const { deps, themesDir } = fakeRouteDeps();
  const before = deps.themes.find((t) => t.manifest.id === "plain");
  assert.equal(before?.tokens["--ink"], "#000");
  fs.writeFileSync(path.join(themesDir, "plain", "tokens.json"), '{"--ink":"#123456"}', "utf8");
  const trashed = (await trashFile(deps, { themeId: "plain", path: "styles.css" })) as { trashedPath: string };
  assert.equal(deps.themes.find((t) => t.manifest.id === "plain")?.status, "valid");
  assert.equal(deps.themes.find((t) => t.manifest.id === "plain")?.tokens["--ink"], "#123456", "trash must reload the live theme data");

  fs.writeFileSync(path.join(themesDir, "plain", "tokens.json"), '{"--ink":"#abcdef"}', "utf8");
  await wired(deps, "theme_restore_trashed_file").handler(executionContext({ themeId: "plain", trashedPath: trashed.trashedPath }));
  assert.equal(deps.themes.find((t) => t.manifest.id === "plain")?.status, "valid");
  assert.equal(deps.themes.find((t) => t.manifest.id === "plain")?.tokens["--ink"], "#abcdef", "restore must reload the live theme data");
});

// Owner rule 2026-10-08: trash is restorable, so the host policy runs it without a dialog.
test("n06: theme trash is reversible, so the host policy runs it without approval and the bytes stay restorable", async () => {
  const {deps, themesDir} = fakeRouteDeps();
  const original = fs.readFileSync(path.join(themesDir, "plain", "styles.css"));
  const headless = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }), { surfaces: undefined, options: { contributions } }).find(r => r.descriptor.id === "theme_trash_file")!;
  const result = await headless.handler(executionContext({ themeId: "plain", path: "styles.css" })) as {trashed: boolean; trashedPath: string};
  assert.equal(result.trashed, true);
  assert.deepEqual(fs.readFileSync(path.join(themesDir, "plain", result.trashedPath)), original);
  await wired(deps, "theme_restore_trashed_file").handler(executionContext({themeId: "plain", trashedPath: result.trashedPath}));
  assert.deepEqual(fs.readFileSync(path.join(themesDir, "plain", "styles.css")), original);
});
