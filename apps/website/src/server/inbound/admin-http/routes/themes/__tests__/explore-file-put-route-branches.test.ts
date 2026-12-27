import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";
import type { NextFunction, Request, Response } from "express";

import { discoverAllBuiltInThemes } from "#src/features/theme/index";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { registerAdminThemeFilePutRoute } from "#src/server/runtime/composition/modules/theme-explore";
import type { ContentRouteDeps } from "#src/server/runtime/composition/modules/content";

/**
 * @file Branch coverage for `registerAdminThemeFilePutRoute` not already exercised by
 * `explore-built-theme-gate.test.ts` (the ADR-020 §5 write-scope split) or
 * `explore-liquid-readable.test.ts` (the `.liquid` read-only-group refusal): the `content` type
 * check, `isThemeFileWritable`'s per-GROUP outcomes on an ORDINARY (non-compiled) theme (`asset` and,
 * as of 2026-08-29, `script` both writable; `other` read-only — `config`/`page` are already covered
 * elsewhere via `tokens.json`/`pages/index.html` writes), a compiled theme's `theme.json` PUT (the one case where
 * `isInsideCompiledSourceDir`'s `relativePath !== "theme.json"` condition is FALSE), and the route's
 * own catch-all (a non-`ThemePathError` write failure -> 500).
 */

const WORKSPACE_ID = "ws-file-put-branches";

function makePlainThemesRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-file-put-branches-"));
  const dir = path.join(root, "static", "plain");
  fs.mkdirSync(path.join(dir, "pages"), { recursive: true });
  fs.mkdirSync(path.join(dir, "css"), { recursive: true });
  fs.writeFileSync(path.join(dir, "pages", "index.html"), "<html><body>x</body></html>", "utf8");
  fs.writeFileSync(path.join(dir, "css", "styles.css"), "body{}", "utf8");
  fs.writeFileSync(path.join(dir, "tokens.json"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, "logo.svg"), "<svg></svg>", "utf8");
  fs.writeFileSync(path.join(dir, "main.js"), "console.log('x')", "utf8");
  fs.writeFileSync(path.join(dir, "notes.md"), "# hi", "utf8");
  fs.writeFileSync(
    path.join(dir, "theme.json"),
    JSON.stringify({ id: "plain", name: "Plain", version: "1.0.0", tier: "static", engine: 1 })
  );
  return root;
}

function makeCompiledThemesRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-file-put-compiled-"));
  const dir = path.join(root, "static", "compiled");
  fs.mkdirSync(path.join(dir, "pages"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "pages", "index.html"), "<html><body>x</body></html>", "utf8");
  fs.writeFileSync(path.join(dir, "src", "Header.tsx"), "source", "utf8");
  fs.writeFileSync(
    path.join(dir, "theme.json"),
    JSON.stringify({
      id: "compiled",
      name: "Compiled",
      version: "1.0.0",
      tier: "static",
      engine: 1,
      build: { source: "compiled", sourceDir: "src", artifactHashes: {} },
    }),
    "utf8"
  );
  return root;
}

function buildTestApp(themesDir: string): express.Express {
  const routeErrors = createRouteIncidentReporter().errors;
  const themes = discoverAllBuiltInThemes({ dir: themesDir, source: "site" });
  const deps = {
    workspaceId: WORKSPACE_ID,
    authorize: async () => ({ allowed: true, reason: "matched" }),
    themes,
    themesDir,
  } as unknown as ContentRouteDeps;
  const app = express();
  app.use(express.json());
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.locals.principal = { id: "test-principal" };
    next();
  });
  registerAdminThemeFilePutRoute({ errors: routeErrors, app, deps });
  return app;
}

const BASE = (themeId: string) => `/api/admin/v1/workspaces/${WORKSPACE_ID}/themes/${themeId}`;

test("PUT with a non-string content field 400s INVALID_BODY", async (t) => {
  const themesDir = makePlainThemesRoot();
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${BASE("plain")}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "notes.md", content: 12345 }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "INVALID_BODY");
});

test("PUT with content missing entirely 400s INVALID_BODY (undefined is not a string)", async (t) => {
  const themesDir = makePlainThemesRoot();
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${BASE("plain")}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "notes.md" }),
  });
  assert.equal(res.status, 400);
});

test("PUT of an .svg (asset group) on an ordinary theme succeeds -- isThemeFileWritable is true for 'asset'", async (t) => {
  const themesDir = makePlainThemesRoot();
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${BASE("plain")}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "logo.svg", content: "<svg><circle/></svg>" }),
  });
  assert.equal(res.status, 200);
  assert.equal(fs.readFileSync(path.join(themesDir, "static", "plain", "logo.svg"), "utf8"), "<svg><circle/></svg>");
});

test("PUT of a .js file (script group) on an ordinary theme succeeds -- 2026-08-29 owner ask reversed the 2026-08-11 READ_ONLY_GROUPS exclusion; CONTENT_EDIT_LOCKED_GROUPS no longer includes 'script'", async (t) => {
  const themesDir = makePlainThemesRoot();
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);
  const target = path.join(themesDir, "static", "plain", "main.js");

  const res = await fetch(`${baseUrl}${BASE("plain")}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "main.js", content: "alert(1)" }),
  });
  assert.equal(res.status, 200, `expected a script PUT to succeed, got ${res.status}`);
  assert.equal(fs.readFileSync(target, "utf8"), "alert(1)");
});

test("PUT of a .md file ('other' group) on an ordinary theme is refused 403 -- CONTENT_EDIT_LOCKED_GROUPS still covers 'other'", async (t) => {
  const themesDir = makePlainThemesRoot();
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${BASE("plain")}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "notes.md", content: "# changed" }),
  });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { code: string };
  assert.equal(body.code, "READ_ONLY_FILE");
});

test("PUT of theme.json on a COMPILED theme succeeds via the general isThemeFileWritable path, not the sourceDir extension allowlist", async (t) => {
  // `isInsideCompiledSourceDir` is `build?.source === "compiled" && writeScope.kind === "editable" &&
  // relativePath !== "theme.json"` -- this is the one case that makes the third condition FALSE while
  // the first two are true, routing PUT to the plain `isThemeFileWritable(path)` check instead of
  // `isSourceDirWritableExtension`. `theme.json` is `config` group + `.json` extension, so it passes
  // either way -- this test proves it takes THIS branch, not merely that it succeeds.
  const themesDir = makeCompiledThemesRoot();
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${BASE("compiled")}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      path: "theme.json",
      content: JSON.stringify({
        id: "compiled",
        name: "Compiled Renamed",
        version: "1.0.0",
        tier: "static",
        engine: 1,
        build: { source: "compiled", sourceDir: "src", artifactHashes: {} },
      }),
    }),
  });
  assert.equal(res.status, 200, `expected theme.json PUT to succeed, got ${res.status}`);
  const onDisk = JSON.parse(fs.readFileSync(path.join(themesDir, "static", "compiled", "theme.json"), "utf8")) as {
    name: string;
  };
  assert.equal(onDisk.name, "Compiled Renamed");
});

test("PUT of a WRITABLE-extension path that still escapes the theme folder via traversal 400s ThemePathError, not 403 -- the group/generated checks pass, but the write itself is refused by containment", async (t) => {
  // Every other refused-PUT test in this suite is refused by the GROUP/generated-path gate before
  // `writeThemeFile` is ever called (an `other`/`script` extension, or a `preview/` path). This one
  // uses a `.css` path (writable group, not generated by any of THIS theme's rules) whose `..`
  // segments still resolve outside the theme folder once normalized -- exercising the route's OWN
  // `catch` -> `sendThemeFileError` -> `ThemePathError` -> 400 branch, which no PUT test reaches yet.
  const themesDir = makePlainThemesRoot();
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${BASE("plain")}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "css/../../../../etc/evil.css", content: "body{}" }),
  });
  const body = (await res.json()) as { code?: string; error?: string };
  assert.equal(res.status, 400, `expected a traversal write to 400, got ${res.status}: ${JSON.stringify(body)}`);
  assert.equal(body.code, "INVALID_THEME_PATH");
});

/** Writes a file one byte past the 1 MB text-read limit at `css/huge.css` and returns its path and text. */
function writeOversizedCss(themesDir: string): { target: string; original: string } {
  const target = path.join(themesDir, "static", "plain", "css", "huge.css");
  const original = "x".repeat(1_000_001);
  fs.writeFileSync(target, original, "utf8");
  return { target, original };
}

const OVERSIZED_OVERWRITE_REFUSAL = {
  error: "file 'css/huge.css' exceeds the 1000000-byte readable limit; overwriting it requires overwriteOversized: true",
  code: "INVALID_THEME_PATH",
};

test("PUT over an existing file past the 1 MB text-read limit, without overwriteOversized, 400s and leaves its bytes on disk", async (t) => {
  // GET /file refuses this file, so the admin editor never holds its text and never sends the flag.
  // Checking only the NEW body's size let a short body replace the whole file.
  const themesDir = makePlainThemesRoot();
  const { target, original } = writeOversizedCss(themesDir);
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${BASE("plain")}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "css/huge.css", content: "body{}" }),
  });
  assert.equal(res.status, 400);
  assertAdminResponse({ actual: await res.json(), expected: OVERSIZED_OVERWRITE_REFUSAL });
  assert.equal(fs.readFileSync(target, "utf8"), original);
});

test("PUT over an oversized file with overwriteOversized as the STRING 'true' is still refused -- only the boolean true opts in", async (t) => {
  const themesDir = makePlainThemesRoot();
  const { target, original } = writeOversizedCss(themesDir);
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${BASE("plain")}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "css/huge.css", content: "body{}", overwriteOversized: "true" }),
  });
  assert.equal(res.status, 400);
  assertAdminResponse({ actual: await res.json(), expected: OVERSIZED_OVERWRITE_REFUSAL });
  assert.equal(fs.readFileSync(target, "utf8"), original);
});

test("PUT over an oversized file with overwriteOversized: true replaces it", async (t) => {
  const themesDir = makePlainThemesRoot();
  const { target } = writeOversizedCss(themesDir);
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${BASE("plain")}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "css/huge.css", content: "body{}", overwriteOversized: true }),
  });
  assert.equal(res.status, 200);
  // The write answers with the new file's sha-256 (a04ef8f8ae), so a caller can pass it back as the next write's guard.
  assert.deepEqual(await res.json(), { path: "css/huge.css", bytes: 6, hash: createHash("sha256").update("body{}").digest("hex") });
  assert.equal(fs.readFileSync(target, "utf8"), "body{}");
});

test("PUT over an existing file of exactly 1 MB succeeds without the flag -- GET /file can still read it", async (t) => {
  const themesDir = makePlainThemesRoot();
  const target = path.join(themesDir, "static", "plain", "css", "at-limit.css");
  fs.writeFileSync(target, "x".repeat(1_000_000), "utf8");
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${BASE("plain")}/file`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "css/at-limit.css", content: "body{}" }),
  });
  assert.equal(res.status, 200);
  assert.equal(fs.readFileSync(target, "utf8"), "body{}");
});

test("PUT that fails for a reason OTHER than ThemePathError 500s via sendThemeFileError's generic branch", async (t) => {
  const themesDir = makePlainThemesRoot();
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const target = fs.realpathSync(path.join(themesDir, "static", "plain", "logo.svg"));
  const original = fs.readFileSync(target, "utf8");
  const app = buildTestApp(themesDir);
  const baseUrl = await startTestServer(app, t);
  const rename = fs.renameSync;
  let reached = false;
  const fault = t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
    if (String(args[1]) === target) {
      reached = true;
      throw Object.assign(new Error("injected rename failure"), { code: "EIO" });
    }
    return rename(...args);
  });
  syncBuiltinESMExports();
  try {
    const res = await fetch(`${baseUrl}${BASE("plain")}/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "logo.svg", content: "<svg><circle/></svg>" }),
    });
    assert.equal(reached, true, "the real atomic writer must reach the failed rename");
    assert.equal(res.status, 500);
    assertAdminResponse({ actual: await res.json(), expected: { error: "internal error" } }, { failure: {"message":"The theme save could not be completed.","action":"Check whether your changes were saved before repeating the save. Copy details and report this problem.","step":"Save theme"} });
    assert.equal(fs.readFileSync(target, "utf8"), original);
    assert.deepEqual(fs.readdirSync(path.dirname(target)).filter((name) => name.startsWith(".logo.svg.")), []);
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }
});
