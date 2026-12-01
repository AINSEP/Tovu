import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { describeRejection, markersOfType, scanEmbedMarkers, withAddedId } from "@jini-ai/cms/widgets/markers";

/**
 * @file CANARIES for the unified `data-embed-config` marker spine (2026-08-10).
 *
 * These run against the REAL theme files on disk, not fixtures, and they exist to answer one
 * question before any consumer is rewired: does the one shared parser actually understand every
 * marker the 93 migrated theme files contain? A fixture suite can only prove the parser understands
 * markup the same author wrote for it.
 *
 * They are deliberately cheap and blunt. If a canary fails, the migration is wrong somewhere and no
 * amount of consumer-side work is worth doing yet.
 */

const THEMES = path.resolve(import.meta.dirname, "../../../../../../../content/themes/static");
const read = (rel: string): string => readFileSync(path.join(THEMES, rel), "utf8");

/** Include every HTML file so new templates participate in both migration checks. */
function themeHtmlFiles({ dir }: { dir: string }, { root = dir }: { root?: string } = {}): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return themeHtmlFiles({ dir: file }, { root });
    return entry.isFile() && entry.name.endsWith(".html") ? [path.relative(root, file)] : [];
  }).sort();
}

/** Keep the sweep's diagnostics testable without changing any bundled theme. */
function inspectThemeMarkers({ themesDir }: { themesDir: string }, _optional: Record<string, never> = {}) {
  const files = themeHtmlFiles({ dir: themesDir });
  const problems: string[] = [];
  let total = 0;
  for (const file of files) {
    const html = readFileSync(path.join(themesDir, file), "utf8");
    const { markers, rejected } = scanEmbedMarkers({ html });
    total += markers.length;
    for (const rejection of rejected) problems.push(`${file} — ${describeRejection({ rejection })}`);
  }
  return { files, problems, total };
}

/**
 * Mirrors `theme.ts`'s own `apiVersion === 2` branch (`loadStaticTierAssets`, lines ~610/629): v1
 * keeps `pages/` at the theme root plus root-level `nav.html`/`footer*.html`; v2 nests both under
 * `render/` (`theme-authoring-guide-v2.md` §3). Reading each theme's OWN `theme.json` rather than
 * hardcoding one layout keeps this canary correct for whichever schema version a theme actually
 * declares — today that is all 7 static themes on v2, but the canary should not silently start
 * lying the day a v1 theme (built-in or site-installed) exists again.
 */
function apiVersionOf({ themeId, themesDir }: { themeId: string; themesDir: string }, _optional: Record<string, never> = {}): number | undefined {
  const manifest = JSON.parse(readFileSync(path.join(themesDir, themeId, "theme.json"), "utf8")) as { apiVersion?: number };
  return manifest.apiVersion;
}

/** A theme page's real on-disk path, relative to `THEMES`, e.g. `basic/render/pages/index.html`
 * (v2) or `basic/pages/index.html` (v1). `page` is the filename stem, no `.html`. */
function pagePath({ themeId, page }: { themeId: string; page: string }, { themesDir = THEMES }: { themesDir?: string } = {}): string {
  const pagesDir = apiVersionOf({ themeId, themesDir }) === 2 ? "render/pages" : "pages";
  return `${themeId}/${pagesDir}/${page}.html`;
}

test("canary: every marker in every migrated theme file parses, with zero rejections", () => {
  // The whole point of the sweep. One unparseable marker anywhere means a broken page in production
  // AND a reference silently missing from the entry_refs index that safe-delete trusts.
  const { files, problems, total } = inspectThemeMarkers({ themesDir: THEMES });
  assert.ok(files.length > 10, "the sweep must include more than the old ten canaries");
  assert.deepEqual(problems, [], `unparseable markers found:\n${problems.join("\n")}`);
  assert.ok(total > 20, `expected the real themes to contain many markers, found ${total}`);
});

test("canary: no theme still carries an attribute from the retired vocabularies", () => {
  // The migration is only real if the OLD spellings are gone. A file carrying both would parse fine
  // here and still render through a stale code path somewhere else.
  const retired = [
    "data-embed-type=",
    "data-embed-id=",
    "data-embed-variant=",
    "data-tovu-slot=",
    "data-slot-variant=",
    "data-nav-current=",
  ];
  const files = themeHtmlFiles({ dir: THEMES });
  for (const file of files) {
    // Comments legitimately mention the old names; only live markup matters, so strip comments first.
    const live = read(file).replace(/<!--[\s\S]*?-->/g, "");
    for (const attr of retired) {
      assert.ok(!live.includes(attr), `${file} still carries a retired attribute: ${attr}`);
      assert.doesNotMatch(live, new RegExp(`\\s${attr.slice(0, -1)}\\s*=`, "i"), `${file} still carries a retired attribute: ${attr}`);
    }
  }
});

test("canary: the nav partial marker carries type, id, and its current-page key", () => {
  const { markers } = scanEmbedMarkers({ html: read(pagePath({ themeId: "tovu-theme", page: "index" })) });
  const nav = markers.find((m) => m.type === "partial" && m.id === "nav");
  assert.ok(nav, "basic/index.html must reference the nav partial");
  assert.equal(nav.config.current, "index", "the current-page hint must survive the migration into config");
});

test("canary: the footer variant survived as a config key, not a lost attribute", () => {
  const { markers } = scanEmbedMarkers({ html: read(pagePath({ themeId: "tovu-theme", page: "signin" })) });
  const footer = markers.find((m) => m.type === "partial" && m.id === "footer");
  assert.ok(footer, "signin.html must reference the footer partial");
  assert.equal(footer.config.variant, "minimal", "signin uses the minimal footer — losing this is a silent visual regression");
});

test("canary: the docs sidebar keeps its tree variant AND its authored fallback content", () => {
  // The docs sidebar template is `posts-sidebar.html` (it was `blog-sidebar-template.html` before the
  // posts-*/pages-* template rename).
  const html = read(pagePath({ themeId: "tovu-theme", page: "posts-sidebar" }));
  const menu = markersOfType({ html: html, type: "menu" })[0];
  assert.ok(menu, "the docs template must reference a menu");
  // `docs-section` — the reserved id the route layer resolves to the current page's docs section
  // (`pages.ts` `DOCS_SECTION_MENU_ID`). It replaced `docs-current-page-sidebar` (2026-08-31
  // docs-nav restructure), which had itself replaced the old fixed `docs-themes-menu` literal; see
  // `pages.ts`'s `resolveStaticMenusForRender` for how one id resolves to a different real menu per page.
  assert.equal(menu.config.id, "docs-section");
  assert.equal(menu.config.variant, "tree");
  // The permissive match is load-bearing: a theme marker's inner content is a real fallback shown
  // when nothing resolves. The old widgets-pipeline regex required an EMPTY div and would have
  // silently skipped this marker entirely.
  assert.ok(menu.whole.includes("No docs menu bound yet"), "authored fallback content must be captured, not skipped");
});

test("canary: the real theme's content-slot marker carries no id, and a real id can be added without breaking the JSON", () => {
  // The real posts-default.html content marker has no id until render-time injection. Adding
  // the current entity id must produce legal, re-parseable JSON while preserving authored config.
  const html = read(pagePath({ themeId: "tovu-theme", page: "posts-default" }));
  const { markers, rejected } = scanEmbedMarkers({ html: html });
  assert.deepEqual(rejected, []);
  const content = markers.find((m) => m.type === "content");
  assert.ok(content, "the template must carry a content marker");
  assert.equal(content.id, undefined, "the theme's own authored marker carries no id — that is what makes it a template slot");

  const withId = withAddedId({ marker: content, id: "22222222-2222-4222-8222-222222222222" });
  const { markers: reparsed, rejected: reparsedRejected } = scanEmbedMarkers({ html: withId });
  assert.deepEqual(reparsedRejected, [], "adding an id must still produce valid, parseable JSON");
  assert.equal(reparsed[0]?.type, "content");
  assert.equal(reparsed[0]?.id, "22222222-2222-4222-8222-222222222222");
});

test("canary: other authored attributes on a marker element are preserved verbatim", () => {
  // The docs nav carries class and aria-label. A substitution that rebuilds the tag from config
  // alone would drop them — losing styling and the accessible name with no test failing elsewhere.
  const html = read(pagePath({ themeId: "tovu-theme", page: "posts-sidebar" }));
  const menu = markersOfType({ html: html, type: "menu" })[0];
  assert.ok(menu.attrs.includes('class="docs-nav"'), menu.attrs);
  assert.ok(menu.attrs.includes('aria-label="Documentation"'), menu.attrs);
  assert.equal(menu.tag, "nav", "the marker's own tag must be reported so a rebuild keeps it");
});

test("canary: malformed config is REJECTED, never silently treated as an empty marker", () => {
  const cases = [
    `<div data-embed-config='{"type":"menu",}'></div>`,
    `<div data-embed-config='["type","menu"]'></div>`,
    `<div data-embed-config='{"id":"no-type-key"}'></div>`,
  ];
  const expectedKinds = ["invalid-json", "not-an-object", "missing-type"];
  const expectedDescriptions = [/not valid JSON/, /must be a JSON object/, /missing a "type"/];
  for (const [i, html] of cases.entries()) {
    const { markers, rejected } = scanEmbedMarkers({ html: html });
    assert.equal(markers.length, 0, `should not yield a marker: ${html}`);
    assert.equal(rejected.length, 1, `should report exactly one rejection: ${html}`);
    assert.equal(rejected[0].problem.kind, expectedKinds[i], "the scanner must retain the actionable rejection reason");
    assert.ok(describeRejection({ rejection: rejected[0] }).length > 20, "a rejection must describe itself well enough to act on");
    assert.match(describeRejection({ rejection: rejected[0] }), expectedDescriptions[i]);
    assert.ok(describeRejection({ rejection: rejected[0] }).includes(rejected[0].problem.raw), "the diagnostic must identify the offending config");
  }
});

test("canary: occurrence numbering is stable and 1-based, for entry_refs locators", () => {
  const html = [
    `<div data-embed-config='{"type":"menu","id":"a"}'></div>`,
    `<div data-embed-config='{"type":"menu","id":"b"}'></div>`,
  ].join("");
  const { markers } = scanEmbedMarkers({ html: html });
  assert.deepEqual(markers.map((m) => m.occurrence), [1, 2]);
  assert.deepEqual(markers.map((m) => m.id), ["a", "b"]);
});

// F5.6: a sweep cannot certify templates it silently omits. Check its traversal
// against an owned filesystem, including a symlink cycle it must not follow.
test("the canary sweep reports malformed nested HTML and ignores non-HTML files and symlinks", t => {
  const root = mkdtempSync(path.join(tmpdir(), "tovu-marker-sweep-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "nested"));
  writeFileSync(path.join(root, "z.html"), `<div data-embed-config='{"type":"menu","id":"root"}'></div>`);
  const malformed = `<div data-embed-config='{"type":"menu",}'></div>`;
  writeFileSync(path.join(root, "nested", "a.html"), malformed);
  writeFileSync(path.join(root, "nested", "readme.txt"), malformed);
  symlinkSync(root, path.join(root, "cycle.html"), "dir");
  assert.deepEqual(themeHtmlFiles({ dir: root }), [path.join("nested", "a.html"), "z.html"]);
  const result = inspectThemeMarkers({ themesDir: root });
  assert.equal(result.total, 1);
  assert.equal(result.problems.length, 1);
  assert.equal(result.problems[0].startsWith(`${path.join("nested", "a.html")} — `), true);
  assert.match(result.problems[0], /not valid JSON/);
  assert.equal(result.problems[0].includes('{"type":"menu",}'), true);
});

test("the canary reads each manifest to locate both legacy and v2 theme pages", t => {
  const themesDir = mkdtempSync(path.join(tmpdir(), "tovu-marker-layout-"));
  t.after(() => rmSync(themesDir, { recursive: true, force: true }));
  for (const [themeId, manifest] of [["legacy", { apiVersion: 1 }], ["modern", { apiVersion: 2 }], ["unversioned", {}]] as const) {
    mkdirSync(path.join(themesDir, themeId));
    writeFileSync(path.join(themesDir, themeId, "theme.json"), JSON.stringify(manifest));
  }
  assert.equal(apiVersionOf({ themeId: "legacy", themesDir }), 1);
  assert.equal(apiVersionOf({ themeId: "modern", themesDir }), 2);
  assert.equal(apiVersionOf({ themeId: "unversioned", themesDir }), undefined);
  assert.equal(pagePath({ themeId: "legacy", page: "index" }, { themesDir }), "legacy/pages/index.html");
  assert.equal(pagePath({ themeId: "modern", page: "signin" }, { themesDir }), "modern/render/pages/signin.html");
  assert.equal(pagePath({ themeId: "unversioned", page: "index" }, { themesDir }), "unversioned/pages/index.html");
});
