import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { loadTheme } from "../theme.js";
import { isPublishableThemePageCandidate, isStandaloneThemePage } from "../theme-page-eligibility.js";
import { setThemePagePublished, ThemePagePublicationError } from "../page-publication.js";

/**
 * @file `theme.json`'s `publishedPages` — the real publish/unpublish mechanism replacing the
 * `_unpublished/` folder convention an agent invented ad hoc (no such feature existed at the time).
 *
 * The one guarantee every other test here exists to prove: a theme that has never recorded a publish
 * decision (`publishedPages` absent) has every ordinary page unpublished — "off by default" applies
 * RETROACTIVELY to every theme, not only ones that opt in going forward (2026-08-30 owner correction:
 * "The pages are not published by default... because then they would have wrong information because
 * they're generic themes"). `index`, `404`, and declared template shells are the only pages this never
 * touches — they stay live regardless of any recorded decision, or lack of one.
 */

function makeStaticThemeDir(files: Record<string, string>, manifestExtra: Record<string, unknown> = {}, themesDir?: string): string {
  const dir = themesDir === undefined ? fs.mkdtempSync(path.join(os.tmpdir(), "tovu-publish-theme-")) : path.join(themesDir, "t");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "theme.json"),
    JSON.stringify({ id: "t", name: "T", version: "1.0.0", tier: "static", engine: 1, ...manifestExtra }),
    "utf8"
  );
  fs.writeFileSync(path.join(dir, "tokens.json"), "{}", "utf8");
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
}

const PAGES = {
  "pages/index.html": "<html></html>",
  "pages/404.html": "<html><body>Missing page</body></html>",
  "pages/about.html": "<html></html>",
  "pages/pricing.html": "<html></html>",
  "pages/page-shell.html": '<div data-embed-config=\'{"type":"content"}\'></div>',
};

test("OFF BY DEFAULT (2026-08-30 owner correction, retroactive): no publishedPages recorded — every ordinary page is unpublished", () => {
  const dir = makeStaticThemeDir(PAGES, { templates: ["page-shell.html"] });
  const theme = loadTheme({ themeDir: dir, id: "t", source: "site" });

  assert.equal(theme.manifest.publishedPages, undefined);
  assert.equal(isStandaloneThemePage({ theme, pageId: "about" }), false);
  assert.equal(isStandaloneThemePage({ theme, pageId: "pricing" }), false);
  // Unaffected by the absent publishedPages list — these were never routable in the first place,
  // and stay live regardless of any recorded decision.
  assert.equal(isStandaloneThemePage({ theme, pageId: "index" }), false);
  assert.equal(isStandaloneThemePage({ theme, pageId: "404" }), false);
  assert.equal(isPublishableThemePageCandidate({ theme, pageId: "404" }), false);
  assert.equal(isStandaloneThemePage({ theme, pageId: "page-shell" }), false);
});

test("publishedPages present: a page NOT in the list is off by default", () => {
  const dir = makeStaticThemeDir(PAGES, { templates: ["page-shell.html"], publishedPages: ["about"] });
  const theme = loadTheme({ themeDir: dir, id: "t", source: "site" });

  assert.equal(isStandaloneThemePage({ theme, pageId: "about" }), true);
  assert.equal(isStandaloneThemePage({ theme, pageId: "pricing" }), false, "off by default once the theme has opted in");
});

test("publishedPages present but empty: every page is off", () => {
  const dir = makeStaticThemeDir(PAGES, { publishedPages: [] });
  const theme = loadTheme({ themeDir: dir, id: "t", source: "site" });

  assert.equal(isStandaloneThemePage({ theme, pageId: "about" }), false);
  assert.equal(isStandaloneThemePage({ theme, pageId: "pricing" }), false);
});

test("publishedPages can never resurrect index, 404, or a declared template shell", () => {
  const dir = makeStaticThemeDir(PAGES, {
    templates: ["page-shell.html"],
    publishedPages: ["index", "404", "page-shell", "about"],
  });
  const theme = loadTheme({ themeDir: dir, id: "t", source: "site" });

  assert.equal(isStandaloneThemePage({ theme, pageId: "index" }), false);
  assert.equal(isStandaloneThemePage({ theme, pageId: "404" }), false);
  assert.equal(isPublishableThemePageCandidate({ theme, pageId: "404" }), false);
  assert.equal(isStandaloneThemePage({ theme, pageId: "page-shell" }), false);
  assert.equal(isStandaloneThemePage({ theme, pageId: "about" }), true);
});

test("isPublishableThemePageCandidate: eligibility is independent of the recorded decision", () => {
  const dir = makeStaticThemeDir(PAGES, { templates: ["page-shell.html"], publishedPages: [] });
  const theme = loadTheme({ themeDir: dir, id: "t", source: "site" });

  // Eligible candidates — true regardless of whether publishedPages currently lists them.
  assert.equal(isPublishableThemePageCandidate({ theme, pageId: "about" }), true);
  assert.equal(isPublishableThemePageCandidate({ theme, pageId: "pricing" }), true);
  // Never eligible at all, decision or not.
  assert.equal(isPublishableThemePageCandidate({ theme, pageId: "index" }), false);
  assert.equal(isPublishableThemePageCandidate({ theme, pageId: "404" }), false);
  assert.equal(isPublishableThemePageCandidate({ theme, pageId: "page-shell" }), false);
  assert.equal(isPublishableThemePageCandidate({ theme, pageId: "does-not-exist" }), false);
});

test("reserved theme page ids cannot be published or routed, even when the manifest lists them", () => {
  const dir = makeStaticThemeDir({ "pages/admin.html": "<p>Admin</p>", "pages/API.html": "<p>API</p>", "pages/apiary.html": "<p>Apiary</p>" }, { publishedPages: ["admin", "API", "apiary"] });
  try {
    const theme = loadTheme({ themeDir: dir, id: "t", source: "site" });
    const manifestBefore = fs.readFileSync(path.join(dir, "theme.json"), "utf8");
    for (const page of ["admin", "API"]) {
      assert.equal(isPublishableThemePageCandidate({ theme, pageId: page }), false);
      assert.equal(isStandaloneThemePage({ theme, pageId: page }), false);
      assert.throws(() => setThemePagePublished({ themes: [theme], themesDir: dir }, { themeId: "t", page, published: true }), error => {
        assert.ok(error instanceof ThemePagePublicationError);
        assert.equal(error.message, `'${page}' is not one of this theme's own standalone pages — it does not exist, or is index/404/a reserved route/a declared template shell`);
        return true;
      });
    }
    assert.equal(fs.readFileSync(path.join(dir, "theme.json"), "utf8"), manifestBefore);
    assert.equal(isStandaloneThemePage({ theme, pageId: "apiary" }), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an existing empty page remains a publishable candidate when no templates are declared", t => {
  const dir = makeStaticThemeDir({ "pages/index.html": "Home", "pages/about.html": "" }, { publishedPages: ["about"] });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const theme = loadTheme({ themeDir: dir, id: "t", source: "site" }, { packageThemesDir: null });
  assert.deepEqual(theme.errors, []);
  assert.equal(theme.pages.about, "");
  assert.equal(theme.manifest.templates, undefined);
  assert.equal(isPublishableThemePageCandidate({ theme, pageId: "about" }), true);
  assert.equal(isStandaloneThemePage({ theme, pageId: "about" }), true);
  assert.equal(isPublishableThemePageCandidate({ theme, pageId: "missing" }), false);
  assert.equal(isStandaloneThemePage({ theme, pageId: "missing" }), false);
});

test("publishing merges the latest on-disk decisions and refreshes what the live renderer sees", t => {
  const themesDir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-publish-merge-"));
  t.after(() => fs.rmSync(themesDir, { recursive: true, force: true }));
  const dir = makeStaticThemeDir(PAGES, { publishedPages: [] }, themesDir);
  const theme = loadTheme({ themeDir: dir, id: "t", source: "site" });
  const themes = [theme];
  assert.equal(isStandaloneThemePage({ theme, pageId: "pricing" }), false);
  const manifest = path.join(dir, "theme.json");
  const existing = JSON.parse(fs.readFileSync(manifest, "utf8"));
  fs.writeFileSync(manifest, JSON.stringify({ ...existing, description: "Edited by the operator", publishedPages: ["pricing", "pricing"] }));
  assert.deepEqual(setThemePagePublished({ themes, themesDir }, { themeId: "t", page: "about", published: true }),
    { page: "about", published: true, publishedPages: ["about", "pricing"] });
  assert.deepEqual(JSON.parse(fs.readFileSync(manifest, "utf8")), {
    ...existing, description: "Edited by the operator", publishedPages: ["about", "pricing"],
  });
  assert.equal(isStandaloneThemePage({ theme: themes[0]!, pageId: "about" }), true);
  assert.equal(isStandaloneThemePage({ theme: themes[0]!, pageId: "pricing" }), true);
});
