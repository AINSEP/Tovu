import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { InMemoryPostRepo } from "#src/features/post/index";
import { loadTheme } from "#src/features/theme/theme";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";

test("public starter pages strip authoring notes from pages and expanded partials", async (t) => {
  const theme = loadTheme({ themeDir: path.resolve("content/themes/static/tovu-starter"), id: "tovu-starter", source: "built-in" });
  assert.equal(theme.status, "valid");
  const kept = [
    `<!--[if IE]><p>legacy</p><![endif]-->`,
    `<!--[if !IE]><!--><p>modern</p><!--<![endif]-->`,
    `<!-- Copyright 2026 Tovu -->`,
    `<!--! SPDX-License-Identifier: Apache-2.0 -->`,
    `<!--jini-listing:1--><article>Card</article><!--/jini-listing:1-->`,
    `<!--$--><span>Hydrated</span><!--/$-->`,
    `<script>const open = "<!--"; const close = "-->";</script>`,
    `<p title="<!-- this is attribute text -->">Text</p>`,
  ];
  const template = `<template><p>Card</p><!-- card author note --></template>`;
  const fallback = `<noscript><p>Fallback</p><!-- fallback author note --></noscript>`;
  theme.pages.index = theme.pages.index.replace("</body>", `${kept.join("")}${template}${fallback}</body>`);
  const deps = createRouteDeps();
  deps.themes = [theme];
  const base = await startTestServer(createApp(deps), t);

  const home = await fetch(base);
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /Read the blog/);
  assert.match(html, /<nav\b/);
  assert.doesNotMatch(html, /Marker: shared header|`variant: "tree"` is REQUIRED|author note/);
  for (const source of kept) assert.ok(html.includes(source), source);
  assert.ok(html.includes("<template><p>Card</p></template>"));
  assert.ok(html.includes("<noscript><p>Fallback</p></noscript>"));

  const missing = await fetch(`${base}/missing-developer-comments-test`);
  assert.equal(missing.status, 404);
  const missingHtml = await missing.text();
  assert.match(missingHtml, /<h1>Page not found<\/h1>/);
  assert.doesNotMatch(missingHtml, /Marker: shared header|`variant: "tree"` is REQUIRED/);
});

test("public Liquid and Handlebars pages strip comments after template execution", async (t) => {
  const storefront = loadTheme({ themeDir: path.resolve("content/themes/templated/storefront"), id: "storefront", source: "built-in" });
  const ledger = loadTheme({ themeDir: path.resolve("development/fixtures/theme-archive/ledger"), id: "ledger", source: "built-in" });
  assert.equal(ledger.status, "valid");
  ledger.handlebarsTemplates.home = `<h1>Rendered {{route}}</h1><!-- Handlebars author note -->`;

  for (const { theme, heading, note } of [
    { theme: storefront, heading: /Made slow\. Built to last\./, note: /kuinetic: remove these lines/ },
    { theme: ledger, heading: /<h1>Rendered home<\/h1>/, note: /Handlebars author note/ },
  ]) {
    assert.equal(theme.status, "valid");
    const deps = createRouteDeps();
    deps.themes = [theme];
    deps.postRepo = new InMemoryPostRepo({});
    const base = await startTestServer(createApp(deps, { themeIdOverride: theme.manifest.id }), t);
    const page = await fetch(base);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, heading);
    assert.doesNotMatch(html, note);
  }
});
