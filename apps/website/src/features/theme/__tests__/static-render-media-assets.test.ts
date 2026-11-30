import assert from "node:assert/strict";
import test from "node:test";

import { buildStaticPortabilityIndex } from "../static-portability-index.js";
import { renderStaticPage } from "../static-render.js";
import type { DiscoveredTheme } from "../theme.js";

function mediaTheme(
  { apiVersion, body, footer = "" }: { apiVersion: 2 | undefined; body: string; footer?: string },
  _optional = {}
): DiscoveredTheme {
  const stylesheet = apiVersion === 2 ? "theme.css" : "styles.css";
  const page = `<html><head><link rel="stylesheet" href="../css/${stylesheet}" /></head><body>${body}
<div data-embed-config='{"type":"partial","id":"footer"}'></div></body></html>`;
  return {
    manifest: { id: "media-assets", name: "Media Assets", version: "1.0.0", tier: "static", engine: 1, apiVersion },
    dir: "/unused",
    tokens: { "--fg": "#123456" },
    tokensLight: {},
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: { index: page, "catalog/item": page },
    partials: { footer },
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  };
}

function renderMedia(
  { theme, standalone }: { theme: DiscoveredTheme; standalone: boolean },
  _optional = {}
): string {
  const html = standalone ? buildStaticPortabilityIndex({ theme }) : renderStaticPage({ theme, pageId: "catalog/item" });
  assert.ok(html);
  return html;
}

for (const apiVersion of [undefined, 2] as const) {
  for (const standalone of [false, true]) {
    const mode = `v${apiVersion ?? 1} ${standalone ? "standalone" : "nested live"}`;
    const prefix = standalone ? "" : "/theme-assets/media-assets/";

    test(`${mode} resolves image, font, poster and vendor attributes from pages and partials`, () => {
      const theme = mediaTheme({ apiVersion,
        body: `<img src='../images/hero.png?v=1&amp;size=2#crop'>
<link rel="preload" as="font" href="../fonts/display.woff2?v=3#font" crossorigin>
<video poster="../assets/images/poster.webp#cover"></video>`,
        footer: `<footer><script src='../assets/vendor/kuinetic/kuinetic.all.min.js?v=4#ready'></script>
<link rel="stylesheet" href="../assets/vendor/carousel.css">
<svg><image href='../assets/images/footer.svg#mark'></image></svg></footer>`,
      });
      const before = structuredClone(theme);
      const html = renderMedia({ theme, standalone });
      assert.ok(html.includes(`src='${prefix}images/hero.png?v=1&amp;size=2#crop'`));
      assert.ok(html.includes(`href="${prefix}fonts/display.woff2?v=3#font"`));
      assert.ok(html.includes(`poster="${prefix}assets/images/poster.webp#cover"`));
      assert.ok(html.includes(`src='${prefix}assets/vendor/kuinetic/kuinetic.all.min.js?v=4#ready'`));
      assert.ok(html.includes(`href="${prefix}assets/vendor/carousel.css"`));
      assert.ok(html.includes(`href='${prefix}assets/images/footer.svg#mark'`));
      assert.equal(html.split("--fg: #123456;").length - 1, 1);
      assert.deepEqual(theme, before, "rendering preserves the source theme");
    });

    test(`${mode} resolves responsive candidates without splitting data or comma-bearing URLs`, () => {
      const theme = mediaTheme({ apiVersion,
        body: `<picture><source srcset="../assets/images/small.avif 480w,  ../assets/images/large.avif?v=2#crop 960w">
<img srcset='data:image/svg+xml,%3Csvg%3E,%3C/svg%3E 1x, ../images/retina.png 2x'></picture>`,
        footer: `<img srcset="../images/plain.png, ../images/large,wide.png 2x, https://cdn.test/photo.png 3x">
<img srcset="data:image/png;base64,AAAA, ../images/fallback.png 2x">`,
      });
      const html = renderMedia({ theme, standalone });
      assert.ok(html.includes(`srcset="${prefix}assets/images/small.avif 480w,  ${prefix}assets/images/large.avif?v=2#crop 960w"`));
      assert.ok(html.includes(`srcset='data:image/svg+xml,%3Csvg%3E,%3C/svg%3E 1x, ${prefix}images/retina.png 2x'`));
      assert.ok(html.includes(`srcset="${prefix}images/plain.png, ${prefix}images/large,wide.png 2x, https://cdn.test/photo.png 3x"`));
      assert.ok(html.includes(`srcset="data:image/png;base64,AAAA, ${prefix}images/fallback.png 2x"`));
    });

    test(`${mode} edits real quoted media attributes while preserving authored HTML and unrelated URLs`, () => {
      const untouched = `<!-- <img src="../images/comment.png"> -->
<script>const sample = '<img src="../images/script.png">';</script>
<div data-src="../images/lazy.png" title='src="../images/title.png"'>src="../images/prose.png"</div>
<img src="https://cdn.test/theme-assets/media-assets/images/remote.png">
<img src="//cdn.test/images/remote.png"><img src="data:image/png;base64,AAAA">
<img src="/theme-assets/media-assets-other/images/other.png"><a href="../contact">Contact</a>`;
      const theme = mediaTheme({ apiVersion,
        body: untouched + `<IMG SRC = '../images/case.png'><img src="../images/arrow&gt;.png">`,
      });
      const html = renderMedia({ theme, standalone });
      assert.ok(html.includes(untouched), "comments, script strings, data attributes and other URLs stay byte-identical");
      assert.ok(html.includes(`<IMG SRC = '${prefix}images/case.png'>`));
      assert.ok(html.includes(`src="${prefix}images/arrow&gt;.png"`));
    });
  }

  test(`v${apiVersion ?? 1} standalone rebases exact same-theme absolute HTML asset URLs only`, () => {
    const scripts = apiVersion === 2 ? "scripts" : "js";
    const theme = mediaTheme({ apiVersion,
      body: `<img src='/theme-assets/media-assets/assets/images/hero.png?v=1#crop'>
<source srcset="/theme-assets/media-assets/assets/images/small.png 1x, /theme-assets/media-assets/assets/images/large.png 2x">
<link rel="stylesheet" href="/theme-assets/media-assets/css/extra.css?v=2#sheet">
<script src="/theme-assets/media-assets/${scripts}/module.js?v=3#ready"></script>`,
      footer: `<link as="font" href='/theme-assets/media-assets/assets/fonts/display.woff2'>
<script src="https://cdn.test/theme-assets/media-assets/assets/vendor/remote.js"></script>`,
    });
    const html = renderMedia({ theme, standalone: true });
    assert.ok(html.includes("src='assets/images/hero.png?v=1#crop'"));
    assert.ok(html.includes('srcset="assets/images/small.png 1x, assets/images/large.png 2x"'));
    assert.ok(html.includes('href="css/extra.css?v=2#sheet"'));
    assert.ok(html.includes(`src="${scripts}/module.js?v=3#ready"`));
    assert.ok(html.includes("href='assets/fonts/display.woff2'"));
    assert.ok(html.includes('src="https://cdn.test/theme-assets/media-assets/assets/vendor/remote.js"'));
    const live = renderMedia({ theme, standalone: false });
    assert.ok(live.includes("src='/theme-assets/media-assets/assets/images/hero.png?v=1#crop'"));
    assert.ok(live.includes(`src="/theme-assets/media-assets/${scripts}/module.js?v=3#ready"`));
  });
}
