import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { checkBuiltThemeConformance } from "../build-conformance.js";

/**
 * @file Direct unit coverage of `checkBuiltThemeConformance` itself — `theme-compiled-load-gate.test.ts`
 * covers it through the real `loadTheme()` install path; this file isolates branches that path doesn't
 * reach on its own: an island hiding inside a PARTIAL (nav/footer), and the shape of a returned
 * `ConformanceIssue` when a page trips more than one rule at once.
 */

const SENTINEL = '<link rel="stylesheet" href="../css/styles.css" />';

function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

test("no pages, no partials, no hashes -> no issues", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  const issues = checkBuiltThemeConformance({ themeId: "empty", themeDir: root, pages: {}, partials: {}, artifactHashes: {} });
  assert.deepEqual(issues, []);
});

test("an island hidden inside a PARTIAL (e.g. a header's cart icon) is checked, same as a page", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: {},
    partials: { nav: '<nav><div data-tovu-island="cart"></div></nav>' },
    artifactHashes: {},
  });

  assert.equal(issues.length, 1);
  assert.equal(issues[0].rule, "island-content");
  assert.equal(issues[0].page, "nav");
});

test("a partial's own content is NOT checked for the stylesheet sentinel or asset paths (only pages are)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  // Neither a sentinel nor a rewritable-asset check applies to a bare partial fragment — the runtime
  // only requires the sentinel on a full PAGE (renderStaticPartial wraps a partial in its own host
  // document that already supplies one). A partial with no sentinel and a raw asset href must not be
  // flagged by rules that only make sense for a complete page document.
  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: {},
    partials: { footer: '<footer><link rel="stylesheet" href=../css/x.css /></footer>' },
    artifactHashes: {},
  });
  assert.deepEqual(issues, []);
});

test("a page tripping the sentinel, asset-path, and island rules simultaneously reports one issue per rule, correctly attributed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  const html =
    '<html><head><link rel="stylesheet" href=../css/x.css /></head>' +
    '<body><div data-tovu-island="widget"></div></body></html>'; // sentinel entirely absent too

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: { index: html },
    partials: {},
    artifactHashes: {},
  });

  const rules = issues.map((i) => i.rule).sort();
  assert.deepEqual(rules, ["asset-path", "island-content", "stylesheet-sentinel"]);
  for (const issue of issues) {
    assert.equal(issue.page, "index");
  }
});

test("artifactHashes verification reads real bytes off themeDir, independent of which page/partial they belong to", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  fs.mkdirSync(path.join(root, "js"), { recursive: true });
  fs.writeFileSync(path.join(root, "js", "main.js"), "console.log(1)", "utf8");

  const okIssues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: {},
    partials: {},
    artifactHashes: { "js/main.js": sha256("console.log(1)") },
  });
  assert.deepEqual(okIssues, []);

  const mismatchIssues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: {},
    partials: {},
    artifactHashes: { "js/main.js": sha256("console.log(2)") },
  });
  assert.equal(mismatchIssues.length, 1);
  assert.equal(mismatchIssues[0].rule, "artifact-hash");
  assert.equal(mismatchIssues[0].page, "js/main.js");
});

test("a page with ZERO '../css/'/'../js/' asset references cannot pass checkAssetPaths by vacuity -- it is named as its own issue, not silently clean", () => {
  // Real-bundler regression (astro-real-bundler-conformance.test.ts): a page whose CSS was inlined and
  // that ships no client JS has nothing for the rewrite-then-detect pipeline to find, so before this
  // fix `checkAssetPaths` returned `[]` -- indistinguishable, from the issues array alone, from a page
  // whose assets were actually verified and found correct. This pins the fix: an asset-less page must
  // report an explicit `asset-path` finding naming that nothing was there to check.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  const html = "<html><head><style>h1{color:purple}</style></head><body><h1>no external assets here</h1></body></html>";

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: { index: html },
    partials: {},
    artifactHashes: {},
  });

  const assetPathIssues = issues.filter((issue) => issue.rule === "asset-path");
  assert.equal(assetPathIssues.length, 1);
  assert.equal(assetPathIssues[0].page, "index");
  assert.match(assetPathIssues[0].message, /no .* asset references/);
});

test("a page with exactly the stylesheet sentinel and nothing else does NOT trip the zero-references vacuity check", () => {
  // The sentinel href itself is a '../css/' reference, so a page that has ONLY the mandatory sentinel
  // (no other assets) must not be flagged as asset-less -- that would make an otherwise-compliant
  // minimal page fail for having too little, which is not what this check is for.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  const html = `<html><head>${SENTINEL}</head><body><h1>fine</h1></body></html>`;

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: { index: html },
    partials: {},
    artifactHashes: {},
  });

  assert.deepEqual(issues, []);
});

test("a well-formed page (sentinel present once, only rewritable asset refs, filled islands) reports nothing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  const html = `<html><head>${SENTINEL}</head><body><div data-tovu-island="cart">1 item</div></body></html>`;

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: { index: html },
    partials: {},
    artifactHashes: {},
  });
  assert.deepEqual(issues, []);
});

/**
 * @file (continued) Full-tree inventory + symlink rejection, promoted 2026-08-12 (see this module's
 * file header): the day untrusted publishers came into scope for themes, `checkArtifactHashes` stopped
 * verifying only the files `build.artifactHashes` LISTS and started accounting for every real file
 * under the generated region. These tests exercise that promotion directly — every one of them would
 * have reported ZERO issues under the prior "listed-file-only" implementation, since none of these
 * scenarios involve a listed hash that's missing or wrong.
 */

test("a real file present in the generated tree but NOT listed in artifactHashes is flagged as unlisted", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  fs.mkdirSync(path.join(root, "js"), { recursive: true });
  fs.writeFileSync(path.join(root, "js", "main.js"), "console.log(1)", "utf8");
  fs.writeFileSync(path.join(root, "js", "vendor.js"), "console.log(2)", "utf8"); // never hashed below

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: {},
    partials: {},
    artifactHashes: { "js/main.js": sha256("console.log(1)") },
  });

  assert.equal(issues.length, 1);
  assert.equal(issues[0].rule, "artifact-hash");
  assert.equal(issues[0].page, "js/vendor.js");
  assert.match(issues[0].message, /has no entry in build\.artifactHashes/);
});

test("a symlink anywhere in the generated tree is refused outright -- never followed, never hashed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  fs.mkdirSync(path.join(root, "js"), { recursive: true });
  const outsideTarget = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-outside-"));
  fs.writeFileSync(path.join(outsideTarget, "secret.js"), "top secret", "utf8");
  fs.symlinkSync(path.join(outsideTarget, "secret.js"), path.join(root, "js", "main.js"));

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: {},
    partials: {},
    // Even a hash that would match the symlink TARGET's real bytes must not let it through --
    // the entry is refused by kind, before any hashing is attempted.
    artifactHashes: { "js/main.js": sha256("top secret") },
  });

  assert.equal(issues.length, 1);
  assert.equal(issues[0].rule, "artifact-hash");
  assert.equal(issues[0].page, "js/main.js");
  assert.match(issues[0].message, /symbolic link/);
});

test("a symlinked DIRECTORY in the generated tree is refused and never descended into", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-outside-dir-"));
  fs.writeFileSync(path.join(outsideDir, "leaked.js"), "leaked", "utf8");
  fs.symlinkSync(outsideDir, path.join(root, "js"));

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: {},
    partials: {},
    artifactHashes: {},
  });

  assert.equal(issues.length, 1);
  assert.equal(issues[0].rule, "artifact-hash");
  assert.equal(issues[0].page, "js");
  assert.match(issues[0].message, /symbolic link/);
  // Nothing under the symlinked directory was walked, so `leaked.js` was never reported at all --
  // neither as a hash mismatch nor as an unlisted file.
  assert.ok(!issues.some((i) => i.page.includes("leaked.js")));
});

test("files inside build.sourceDir are excluded from the full-tree inventory -- not required to be listed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "Header.tsx"), "export const Header = () => null;", "utf8");

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    sourceDir: "src",
    pages: {},
    partials: {},
    artifactHashes: {}, // src/Header.tsx deliberately has no entry
  });

  assert.deepEqual(issues, []);
});

test("theme.json itself is excluded from the full-tree inventory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  fs.writeFileSync(path.join(root, "theme.json"), '{"id":"t"}', "utf8");

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: {},
    partials: {},
    artifactHashes: {}, // theme.json deliberately has no entry
  });

  assert.deepEqual(issues, []);
});

test("an artifactHashes key shaped like a path-traversal string never reaches the filesystem outside themeDir", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-traversal-"));
  fs.writeFileSync(path.join(outsideDir, "passwd"), "root:x:0:0", "utf8");

  // Prior to the full-tree-inventory rewrite, checkArtifactHashes resolved this key with
  // `join(themeDir, relativePath)` and called `readFileSync` on the result directly -- a `../`-shaped
  // key would have been read (and hash-compared) with no containment check at all. The rewrite walks
  // the tree itself and looks keys up in what it found, so a key that no real directory-entry chain
  // could ever produce simply reports "does not exist", the same as any other unmatched key.
  //
  // NOT theoretical: `artifactHashes` keys come from `theme.json`, and the owner has decided anyone
  // can publish a theme -- `theme.json` is attacker-authored data, not trusted build-tool output. A
  // `readFileSync` on a caller-supplied key would have been an arbitrary-file-read oracle (existence
  // and content-hash confirmation) reachable by any published theme's own manifest. Do not "simplify"
  // this back to a direct path join later on the assumption artifactHashes keys are safe -- they are
  // exactly the untrusted input this whole promotion (see build-conformance.ts's file header) exists
  // to defend against.
  const traversalKey = "../".repeat(6) + path.relative(root, path.join(outsideDir, "passwd")).split(path.sep).join("/");

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: {},
    partials: {},
    artifactHashes: { [traversalKey]: sha256("root:x:0:0") },
  });

  assert.equal(issues.length, 1);
  assert.equal(issues[0].rule, "artifact-hash");
  assert.equal(issues[0].page, traversalKey);
  assert.match(issues[0].message, /does not exist on disk/);
});

test("a generated file over the per-file hash-verification byte cap is flagged rather than fully read into memory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  fs.mkdirSync(path.join(root, "js"), { recursive: true });
  const oversized = Buffer.alloc(16 * 1024 * 1024 + 1, "a");
  fs.writeFileSync(path.join(root, "js", "huge.js"), oversized);

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: {},
    partials: {},
    artifactHashes: { "js/huge.js": sha256(oversized) },
  });

  assert.equal(issues.length, 1);
  assert.equal(issues[0].rule, "artifact-hash");
  assert.equal(issues[0].page, "js/huge.js");
  assert.match(issues[0].message, /per-file verification cap/);
});

/**
 * Milestone 3 Blocker A regression: `apiVersion: 2` (v2-shaped compiled theme, `css/theme.css` +
 * `scripts/`) must be checked against the v2 contract, not v1's — otherwise a real v2 compiled theme
 * would fail this gate on every page (missing the v1 sentinel it was never supposed to carry) even
 * though its own shape is entirely correct.
 */
test("a v2-shaped page (css/theme.css sentinel, ../scripts/ asset) passes the gate cleanly under apiVersion: 2", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  const html =
    '<html><head><link rel="stylesheet" href="../css/theme.css" /></head>' +
    '<body><script src="../scripts/main.js"></script></body></html>';

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: { index: html },
    partials: {},
    artifactHashes: {},
    apiVersion: 2,
  });

  assert.deepEqual(issues, []);
});

test("a v1-shaped page (css/styles.css, ../js/) fails the gate under apiVersion: 2 — no silent cross-version pass", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  const html =
    '<html><head><link rel="stylesheet" href="../css/styles.css" /></head>' +
    '<body><script src="../js/main.js"></script></body></html>';

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: { index: html },
    partials: {},
    artifactHashes: {},
    apiVersion: 2,
  });

  const rules = issues.map((i) => i.rule).sort();
  assert.deepEqual(rules, ["asset-path", "stylesheet-sentinel"]);
});

for (const [label, inner] of [
  ["script", "<script>visible only to JavaScript</script>"],
  ["style", "<style>.cart{display:block}</style>"],
  ["comment", "<!-- hidden cart -->"],
  ["nbsp", "&nbsp;"],
  ["numeric nbsp", "&#160;"],
] as const) {
  test(`island containing only ${label} is rejected, nested visible text is accepted`, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-island-invisible-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const issues = checkBuiltThemeConformance({ themeId: "t", themeDir: root,
      pages: { index: `<html><head>${SENTINEL}</head><body><section data-tovu-island="cart">${inner}</section></body></html>` },
      partials: { visible: '<section data-tovu-island="cart"><span><b>1 item</b></span></section>' }, artifactHashes: {} });
    assert.deepEqual(issues.map(({ page, rule }) => ({ page, rule })), [{ page: "index", rule: "island-content" }]);
  });
}

test("generated inventory stops at the 2000-file cap", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-inventory-count-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (let n = 0; n < 2001; n++) fs.writeFileSync(path.join(root, `asset-${n}.js`), "x");
  const issues = checkBuiltThemeConformance({ themeId: "t", themeDir: root, pages: {}, partials: {}, artifactHashes: {} });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].rule, "artifact-hash");
  assert.match(issues[0].message, /2000-file inventory cap/);
});

test("generated inventory stops beyond the 12-level depth cap", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-inventory-depth-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const deep = path.join(root, ...Array.from({ length: 13 }, () => "nested"));
  fs.mkdirSync(deep, { recursive: true });
  fs.writeFileSync(path.join(deep, "unvisited.js"), "x");
  const issues = checkBuiltThemeConformance({ themeId: "t", themeDir: root, pages: {}, partials: {}, artifactHashes: {} });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].rule, "artifact-hash");
  assert.match(issues[0].message, /12-level depth cap/);
});

test("hash verification stops at the cumulative 64MiB cap, independently of the per-file cap", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-inventory-total-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const chunk = Buffer.alloc(16 * 1024 * 1024, "a");
  const digest = sha256(chunk);
  const artifactHashes: Record<string, string> = {};
  for (let n = 0; n < 4; n++) {
    const name = `chunk-${n}.js`;
    fs.writeFileSync(path.join(root, name), chunk);
    artifactHashes[name] = digest;
  }
  fs.writeFileSync(path.join(root, "over.js"), "b");
  artifactHashes["over.js"] = sha256("b");
  fs.writeFileSync(path.join(root, "after.js"), "later");
  artifactHashes["after.js"] = sha256("wrong bytes");
  const issues = checkBuiltThemeConformance({ themeId: "t", themeDir: root, pages: {}, partials: {}, artifactHashes });
  assert.equal(issues.length, 1, "entries after the cap must not be hashed");
  assert.equal(issues[0].page, "over.js");
  assert.equal(issues[0].rule, "artifact-hash");
  assert.match(issues[0].message, /total verified size exceeds the 67108864-byte cap/);
});

test("a non-file, non-directory entry in the generated tree (a FIFO) is skipped: neither hashed nor reported", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-unit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "js"), { recursive: true });
  fs.writeFileSync(path.join(root, "js", "main.js"), "console.log(1)", "utf8");
  execFileSync("mkfifo", [path.join(root, "js", "pipe")]);
  assert.equal(fs.lstatSync(path.join(root, "js", "pipe")).isFIFO(), true, "fixture: a real FIFO");

  const issues = checkBuiltThemeConformance({
    themeId: "t",
    themeDir: root,
    pages: {},
    partials: {},
    artifactHashes: { "js/main.js": sha256("console.log(1)") },
  });

  assert.deepEqual(issues, []);
});

test("an unreadable generated tree is not reported as an empty valid inventory", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-inventory-not-directory-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const notDirectory = path.join(root, "release");
  fs.writeFileSync(notDirectory, "not a theme directory");
  assert.throws(() => checkBuiltThemeConformance({
    themeId: "release", themeDir: notDirectory, pages: {}, partials: {}, artifactHashes: {},
  }), { code: "ENOTDIR", path: notDirectory });
});

test("asset-less v2 pages report the scripts folder for their own contract", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-v2-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const issues = checkBuiltThemeConformance({ themeId: "v2", themeDir: root,
    pages: { home: "<html><head></head><body>Welcome</body></html>" }, partials: {}, artifactHashes: {}, apiVersion: 2 });
  assert.deepEqual(issues.map(({ page, rule }) => ({ page, rule })), [
    { page: "home", rule: "stylesheet-sentinel" }, { page: "home", rule: "asset-path" },
  ]);
  assert.equal(issues[1].message, "page ships no '../css/' or '../scripts/' asset references at all — this check has nothing to verify, which is not the same as verifying the page's assets are correct");
});

test("island text can contain literal angle brackets without being mistaken for empty markup", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-text-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const issues = checkBuiltThemeConformance({ themeId: "text", themeDir: root, pages: {},
    partials: {
      comparison: '<section data-tovu-island="price">2 > 1</section>',
      brackets: '<section data-tovu-island="price"><></section>',
      empty: '<section data-tovu-island="price"><span></span></section>',
    }, artifactHashes: {} });
  assert.deepEqual(issues.map(({ page, rule }) => ({ page, rule })), [{ page: "empty", rule: "island-content" }]);
});

for (const prefix of ["", "sha256:", "sha256-"]) {
  test(`artifact hashes accept uppercase hex with prefix ${JSON.stringify(prefix)}`, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-hash-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(path.join(root, "bundle.js"), "console.log('release')");
    assert.deepEqual(checkBuiltThemeConformance({ themeId: "hash", themeDir: root, pages: {}, partials: {},
      artifactHashes: { "bundle.js": prefix + sha256("console.log('release')").toUpperCase() } }), []);
  });
}

test("generated inventory excludes recovery and authored subtrees without excluding similarly named output", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-conformance-boundary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of [".trash/revisions/123", "src/components", ".trash-assets", "src-built"]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, "file.txt"), "retained bytes");
  }
  const issues = checkBuiltThemeConformance({ themeId: "boundary", themeDir: root, sourceDir: "src", pages: {}, partials: {}, artifactHashes: {} });
  assert.deepEqual(issues.map(({ page, rule }) => ({ page, rule })).sort((a, b) => a.page.localeCompare(b.page)), [
    { page: ".trash-assets/file.txt", rule: "artifact-hash" }, { page: "src-built/file.txt", rule: "artifact-hash" },
  ]);
});
