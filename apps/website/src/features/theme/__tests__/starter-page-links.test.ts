/** The Tovu Starter's text links on pages written as HTML, and its visitor-facing home page. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import postcss from "postcss";

const PAGE_LINK = ".post-detail :is(p, li, dd, td, blockquote, figcaption) a:not([class]):not(nav *)";

for (const prefix of ["", "__original-themes__/"]) {
  const theme = `content/themes/${prefix}static/tovu-starter`;

  // Regression (2026-12-22): links on the published /privacy page looked exactly like its text,
  // because only `.post-detail-body` (block pages and posts) had link styles.
  test(`${theme}: text links on an HTML page are coloured and underlined in both colour modes`, () => {
    const root = postcss.parse(readFileSync(`${theme}/css/theme.css`, "utf8"));
    const declared = (selector: string, prop: string) => {
      const values: string[] = [];
      root.walkRules((rule) => {
        if (rule.selector === selector) rule.walkDecls(prop, (declaration) => { values.push(declaration.value); });
      });
      return values;
    };
    assert.deepEqual(declared(PAGE_LINK, "color"), ["var(--prose-link)"]);
    assert.deepEqual(declared(PAGE_LINK, "text-decoration"), ["underline"]);
    // The same two colours the block pages use, so both kinds of page match.
    assert.deepEqual(declared(".post-detail", "--prose-link"), declared(".post-detail-body", "--prose-link"));
    assert.deepEqual(
      declared(':root[data-theme="light"] .post-detail', "--prose-link"),
      declared(':root[data-theme="light"] .post-detail-body', "--prose-link"),
    );
  });

  // Regression (2026-12-22): the home page's "Edit this page" button took visitors to the admin.
  test(`${theme}: the home page has no link into the admin`, () => {
    const html = readFileSync(`${theme}/render/pages/index.html`, "utf8");
    assert.doesNotMatch(html, /href="\/admin/);
  });
}
