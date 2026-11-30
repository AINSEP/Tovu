import assert from "node:assert/strict";
import test from "node:test";

import { renderStaticPage } from "../static-render.js";
import type { DiscoveredTheme } from "../theme.js";

function partialAssetTheme({ apiVersion }: { apiVersion: 2 | undefined }, _optional = {}): DiscoveredTheme {
  const stylesheet = apiVersion === 2 ? "theme.css" : "styles.css";
  const scripts = apiVersion === 2 ? "scripts" : "js";
  return {
    manifest: { id: "partial-assets", name: "Partial Assets", version: "1.0.0", tier: "static", engine: 1, apiVersion },
    dir: "/unused",
    tokens: { "--fg": "#123456" },
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: {
      "catalog/item": `<html><head><link rel="stylesheet" href="../css/${stylesheet}" /></head><body>
<script src="../${scripts}/page.js"></script>
<div data-embed-config='{"type":"partial","id":"footer"}'></div></body></html>`,
    },
    partials: {
      footer: `<footer>Shared footer<link rel="stylesheet" href='../css/vendor/footer.css?v=1#footer'>
<script src="../${scripts}/vendor/motion.js?v=2#ready"></script>
<script src="https://example.test/remote.js"></script></footer>`,
    },
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  };
}

for (const apiVersion of [undefined, 2] as const) {
  test(`v${apiVersion ?? 1} live pages resolve stylesheet and script references from shared partials`, () => {
    const theme = partialAssetTheme({ apiVersion });
    const before = structuredClone(theme);
    const scripts = apiVersion === 2 ? "scripts" : "js";
    const html = renderStaticPage({ theme, pageId: "catalog/item" });
    assert.ok(html);
    assert.ok(html.includes("Shared footer"));
    assert.ok(html.includes("href='/theme-assets/partial-assets/css/vendor/footer.css?v=1#footer'"));
    assert.ok(html.includes(`src="/theme-assets/partial-assets/${scripts}/vendor/motion.js?v=2#ready"`));
    assert.ok(html.includes(`src="/theme-assets/partial-assets/${scripts}/page.js"`));
    assert.ok(html.includes('src="https://example.test/remote.js"'));
    assert.ok(html.includes("--fg: #123456;"));
    assert.doesNotMatch(html, /(?:href|src)=["']\.\.\/(?:css|scripts|js)\//);
    assert.deepEqual(theme, before, "rendering must leave the source theme snapshot intact");
  });
}
