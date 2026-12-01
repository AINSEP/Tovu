import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { checkTheme, discoverThemeStylesheets, findUnconstrainedElements, type ThemeStylesheets } from "../check-theme-replaced-elements.js";

/**
 * @file Two things, matching `check-embed-marker-drift.test.ts`'s split between parser unit tests
 * and a real-file regression test:
 *
 *  1. `findUnconstrainedElements` parser-shape tests — the comma-split-selector, `@media`-nesting,
 *     and scoped-descendant-selector cases this file's own header calls out as the exact false-pass
 *     shapes a naive substring match would have let through (built directly from real CSS found in
 *     `fuel`'s and `portfolite`'s shipped stylesheets, not invented edge cases).
 *
 *  2. A REAL regression test against the shipped `content/themes/static/tovu-theme/css/theme.css` —
 *     the file this task's fix landed in — proving `checkTheme` reports it clean today, and that it
 *     genuinely goes RED if the fix's own rule is removed (verified by hand: temporarily deleting
 *     `img, video, iframe { max-width: 100%; }` from that file and re-running this exact test failed
 *     with `missing: ["video", "iframe"]` before the line was restored — see this task's handoff for
 *     the pasted before/after run output; this test's job is to keep failing that way forever, not
 *     to re-prove it once by hand).
 */

test("bare comma-split selector list constrains every listed element (basic's own fix shape)", () => {
  const css = `img, video, iframe { max-width: 100%; }`;
  assert.deepEqual(findUnconstrainedElements(css), []);
});

test("each element can be constrained by its own separate rule", () => {
  const css = `
    img { max-width: 100%; }
    video { max-width: 100%; }
    iframe { max-width: 100%; }
  `;
  assert.deepEqual(findUnconstrainedElements(css), []);
});

test("img constrained, video and iframe left with no rule at all — the exact shape all 6 broken themes ship", () => {
  const css = `img { max-width: 100%; display: block; }`;
  assert.deepEqual(findUnconstrainedElements(css), ["video", "iframe"]);
});

test("a rule inside @media does NOT count — only protects the narrow viewport, not the case that shipped the bug", () => {
  const css = `
    img { max-width: 100%; }
    @media (max-width: 640px) {
      video, iframe { max-width: 100%; }
    }
  `;
  assert.deepEqual(findUnconstrainedElements(css), ["video", "iframe"]);
});

test("a scoped descendant selector does NOT count as a general rule (fuel's/portfolite's real youtube-embed CSS)", () => {
  // Real rule from src/themes/static/fuel/css/theme.css and portfolite's — protects an iframe only
  // inside .youtube-embed, not every iframe the theme might render elsewhere.
  const css = `.post-detail-body .youtube-embed iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }`;
  assert.deepEqual(findUnconstrainedElements(css), ["img", "video", "iframe"]);
});

test("a quoted declaration value containing a literal brace cannot desync brace counting", () => {
  const css = `
    .icon::before { content: "{"; }
    img, video, iframe { max-width: 100%; }
  `;
  assert.deepEqual(findUnconstrainedElements(css), []);
});

test("no CSS at all reports every replaced element as unconstrained", () => {
  const theme: ThemeStylesheets = { themeId: "empty-fixture", themeDir: "/nonexistent", cssFiles: [] };
  const finding = checkTheme(theme);
  assert.ok(finding);
  assert.deepEqual(finding.missing, ["img", "video", "iframe"]);
});

test("REGRESSION: the shipped tovu-theme stylesheet passes the replaced-element declaration check", () => {
  const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
  const cssPath = path.join(REPO_ROOT, "content", "themes", "static", "tovu-theme", "css", "theme.css");
  assert.ok(fs.existsSync(cssPath), `expected ${cssPath} to exist`);

  const theme: ThemeStylesheets = { themeId: "tovu-theme", themeDir: path.dirname(path.dirname(cssPath)), cssFiles: [cssPath] };
  const finding = checkTheme(theme);

  assert.equal(
    finding,
    null,
    `expected tovu-theme's theme.css to declare img/video/iframe constraints, got: ${JSON.stringify(finding)}`,
  );
});

test("theme discovery recurses, ignores loose files, and sorts themes and stylesheets", (t) => {
  const scanDir = fs.mkdtempSync(path.join(os.tmpdir(), "theme-discovery-"));
  t.after(() => fs.rmSync(scanDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(scanDir, "zeta", "nested"), { recursive: true });
  fs.mkdirSync(path.join(scanDir, "alpha"));
  fs.writeFileSync(path.join(scanDir, "loose.css"), "video { max-width:100%; }");
  fs.writeFileSync(path.join(scanDir, "zeta", "z.css"), "iframe { max-width:100%; }");
  fs.writeFileSync(path.join(scanDir, "zeta", "nested", "a.css"), "img, video { max-width:100%; }");
  fs.writeFileSync(path.join(scanDir, "zeta", "nested", "notes.txt"), "not a stylesheet");
  const themes = discoverThemeStylesheets(scanDir);
  assert.deepEqual(themes, [
    { themeId: "alpha", themeDir: path.join(scanDir, "alpha"), cssFiles: [] },
    { themeId: "zeta", themeDir: path.join(scanDir, "zeta"), cssFiles: [
      path.join(scanDir, "zeta", "nested", "a.css"), path.join(scanDir, "zeta", "z.css"),
    ] },
  ]);
  assert.equal(checkTheme(themes[1]!), null, "constraints combine across stylesheets");
  assert.deepEqual(checkTheme(themes[0]!), { themeId: "alpha", cssFiles: [], missing: ["img", "video", "iframe"] });
  assert.deepEqual(discoverThemeStylesheets(path.join(scanDir, "missing")), []);
});

test("CSS parsing keeps escaped quotes, comments and non-media at-rules from hiding unconditional rules", () => {
  const css = String.raw`
    /* video { max-width: 100%; } */
    @supports (display: grid) {
      .icon::before { content: 'it\'s }'; }
      IMG, , iframe { max-width: 100%; }
    }
    @media print { video { max-width: 100%; } }
    }
  `;
  assert.deepEqual(findUnconstrainedElements(css), ["video"]);
});

test("theme CLI succeeds on split stylesheets and reports every deficient theme with its location", (t) => {
  const scanDir = fs.mkdtempSync(path.join(os.tmpdir(), "theme-cli-"));
  t.after(() => fs.rmSync(scanDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(scanDir, "clean"));
  fs.writeFileSync(path.join(scanDir, "clean", "a.css"), "img, video { max-width:100%; }");
  fs.writeFileSync(path.join(scanDir, "clean", "b.css"), "iframe { max-width:100%; }");
  const repo = path.resolve(import.meta.dirname, "../../..");
  const script = path.join(repo, "development/scripts/check-theme-replaced-elements.ts");
  const args = ["--import", "tsx", script, "--dir", scanDir];
  const clean = spawnSync(process.execPath, args, { cwd: repo, encoding: "utf8" });
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stderr, "");
  assert.equal(clean.stdout, `check:theme-replaced-elements — OK: 1 theme(s) scanned under ${path.relative(repo, scanDir)}; every theme constrains img, video, and iframe.\n`);

  fs.mkdirSync(path.join(scanDir, "empty"));
  fs.mkdirSync(path.join(scanDir, "partial"));
  const partial = path.join(scanDir, "partial", "theme.css");
  fs.writeFileSync(partial, "img { max-width:100%; }");
  const broken = spawnSync(process.execPath, args, { cwd: repo, encoding: "utf8" });
  assert.equal(broken.status, 1);
  assert.equal(broken.stdout, "");
  assert.equal(broken.stderr, [
    `check:theme-replaced-elements — 2 of 3 theme(s) under ${path.relative(repo, scanDir)} have unconstrained replaced element(s):`,
    "  - empty [(no .css file found)]: missing unconditional max-width:100% for img, video, iframe",
    `  - partial [${path.relative(repo, partial)}]: missing unconditional max-width:100% for video, iframe`,
    "",
  ].join("\n"));
});
