import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { renderStaticPage } from "../static-render.js";
import { discoverAllBuiltInThemes } from "../theme-discovery.js";
import { isStandaloneThemePage } from "../theme-page-eligibility.js";

const root = resolve(import.meta.dirname, "../../../../../..");
const guide = readFileSync(resolve(root, "development/docs/themes/themes-guide.md"), "utf8");

test("the tutorial starts with the installed theme copy action", () => {
  assert.match(guide, /\*\*Copy theme\*\*/);
  assert.doesNotMatch(guide, /themes\/static\/basic\b/);
});

test("the tutorial page renders on its own after enabling the page", () => {
  const example = guide.match(/```html\s*(<!doctype html>[\s\S]*?<\/html>)/i)?.[1];
  assert.ok(example, "The theme guide includes the standalone page example");
  const themes = discoverAllBuiltInThemes({ dir: resolve(root, "content/themes"), source: "built-in" });
  const source = themes.find(theme => theme.manifest.tier === "static" && theme.status === "valid");
  assert.ok(source, "The example theme source is available");
  // Standalone pages have no content record to supply a title or guarantee shared partials.
  const theme = {
    ...source, pages: { team: example }, partials: {},
    manifest: { ...source.manifest, publishedPages: ["team"] },
  };
  assert.ok(isStandaloneThemePage({ theme, pageId: "team" }), "The Team page resolves as a standalone theme page");
  const html = renderStaticPage({ theme, pageId: "team" });
  assert.ok(html, "The standalone Team page renders");
  assert.match(html, /<title>Our team<\/title>/i);
  assert.match(html, /<h1>Our team<\/h1>/i);
  assert.doesNotMatch(example, /data-embed-config|<script\b/);
  assert.ok(html.includes(`/theme-assets/${source.manifest.id}/css/theme.css`), "The Team page references its theme stylesheet");
});
