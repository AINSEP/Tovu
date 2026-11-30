import assert from "node:assert/strict";
import test from "node:test";

import { buildStaticPortabilityIndex } from "../static-portability-index.js";
import { renderStaticPage, renderStaticPartial } from "../static-render.js";
import type { DiscoveredTheme } from "../theme.js";

function cssTheme(
  { apiVersion, body, footer = "" }: { apiVersion: 2 | undefined; body: string; footer?: string },
  _optional = {}
): DiscoveredTheme {
  const stylesheet = apiVersion === 2 ? "theme.css" : "styles.css";
  const page = `<html><head><link rel="stylesheet" href="../css/${stylesheet}" /></head><body>${body}
<div data-embed-config='{"type":"partial","id":"footer"}'></div></body></html>`;
  return {
    manifest: { id: "inline-assets", name: "Inline Assets", version: "1.0.0", tier: "static", engine: 1, apiVersion },
    dir: "/unused", tokens: { "--fg": "#123456" }, tokensLight: {},
    templates: {}, liquidTemplates: {}, handlebarsTemplates: {},
    pages: { index: page, "catalog/item": page }, partials: { footer }, css: "",
    source: "site", status: "valid", errors: [],
  };
}

function renderCss(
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
    const prefix = standalone ? "" : "/theme-assets/inline-assets/";

    test(`${mode} resolves inline CSS imports and URL functions in pages and shared partials`, () => {
      const css = `@import "../css/nested/base.css?v=2#sheet" layer(base);
@import url('../assets/vendor/motion.css') screen;
@font-face { src: url(../fonts/display.woff2?#font) format('woff2'); }
.hero { background: URL(  "../images/hero (wide).png?v=1#crop"  ), url(../assets/images/texture.png); }`;
      const footer = `<footer STYLE = "background:url('../images/footer.png?v=2&amp;size=3#crop')">
<style>.footer { mask: url('../assets/icons/footer.svg#mark'); }</style></footer>`;
      const theme = cssTheme({ apiVersion, body: `<style data-probe>${css}</style>`, footer });
      const before = structuredClone(theme);
      const html = renderCss({ theme, standalone });
      assert.ok(html.includes(`<style data-probe>${css.replaceAll("../", prefix)}</style>`));
      assert.ok(html.includes(`STYLE = "background:url('${prefix}images/footer.png?v=2&amp;size=3#crop')"`));
      assert.ok(html.includes(`<style>.footer { mask: url('${prefix}assets/icons/footer.svg#mark'); }</style>`));
      assert.equal(html.split("--fg: #123456;").length - 1, 1);
      assert.deepEqual(theme, before, "rendering preserves all source-theme objects and CSS bytes");
    });

    test(`${mode} preserves CSS comments, strings and unrelated HTML while rebasing real CSS tokens`, () => {
      const untouched = `/* url('../images/comment.png') @import "../css/comment.css"; */
.sample { content: "url('../images/string.png')"; --example: '@import "../css/string.css"'; }
.external { background: url(https://cdn.test/images/remote.png), url(//cdn.test/remote.png); }
.data { mask: url('data:image/svg+xml,<svg>../images/data.png</svg>'); filter: url(#blur); }`;
      const htmlOnly = `<!-- <style>.x { background:url('../images/comment.png'); }</style> -->
<script>const sample = "<style>.x { background:url('../images/script.png'); }</style>";</script>
<div data-style="background:url('../images/data.png')" title="url('../images/title.png')">url('../images/prose.png')</div>`;
      const css = `${untouched}
@IMPORT /* keep this comment */ '../css/base.css' print;
.real { background: url('../images/real.png'); }`;
      const theme = cssTheme({ apiVersion, body: `${htmlOnly}<style>${css}</style>` });
      const html = renderCss({ theme, standalone });
      assert.ok(html.includes(htmlOnly));
      assert.ok(html.includes(untouched));
      assert.ok(html.includes(`@IMPORT /* keep this comment */ '${prefix}css/base.css' print;`));
      assert.ok(html.includes(`.real { background: url('${prefix}images/real.png'); }`));
    });

    test(`${mode} handles quoted parentheses, CSS escapes and multiple URL tokens without normalization`, () => {
      const css = String.raw`.hero { background: url('../images/it\'s (wide).png'),url(../images/escaped\)name.png); }
.after { background: url(  ../assets/images/after.png  ); }`;
      const theme = cssTheme({ apiVersion, body: `<style>${css}</style>` });
      const html = renderCss({ theme, standalone });
      assert.ok(html.includes(`<style>${css.replaceAll("../", prefix)}</style>`));
    });

    test(`${mode} rebases same-theme absolute inline CSS URLs only for standalone output`, () => {
      const current = "/theme-assets/inline-assets/";
      const css = `@import '${current}css/extra.css?v=2#sheet';
.hero { background: url('${current}assets/images/hero.png'); }`;
      const untouched = `.other { background: url('/theme-assets/inline-assets-other/images/other.png'); }
.remote { background: url('https://cdn.test/theme-assets/inline-assets/images/remote.png'); }`;
      const theme = cssTheme({ apiVersion, body: `<style>${css}${untouched}</style>`,
        footer: `<div style="mask:url('${current}assets/icons/footer.svg#mark')"></div>` });
      const html = renderCss({ theme, standalone });
      assert.ok(html.includes(standalone ? css.replaceAll(current, "") : css));
      assert.ok(html.includes(untouched));
      assert.ok(html.includes(`style="mask:url('${standalone ? "" : current}assets/icons/footer.svg#mark')"`));
    });

    test(`${mode} resolves inline CSS inside template content and SVG style elements`, () => {
      const theme = cssTheme({ apiVersion, body: `<template><div style="background:url('../images/template.png')"></div></template>
<svg><style>.icon { fill: url('../assets/icons/sprite.svg#icon'); }</style></svg>` });
      const html = renderCss({ theme, standalone });
      assert.ok(html.includes(`style="background:url('${prefix}images/template.png')"`));
      assert.ok(html.includes(`<style>.icon { fill: url('${prefix}assets/icons/sprite.svg#icon'); }</style>`));
    });

    test(`${mode} protects encoded CSS strings, non-CSS style blocks and identifier lookalikes`, () => {
      const encoded = `<div style="content: &quot;url('../images/example.png')&quot;"></div>`;
      const nonCss = `<style type="text/plain">url('../images/plain.png')</style>`;
      const lookalikes = String.raw`.x { --a: myurl('../images/a.png'); --b: --url('../images/b.png');
--c: u\rl('../images/c.png'); --d: éurl('../images/d.png'); }`;
      const body = `${encoded}${nonCss}<style>${lookalikes}
.real { background: url('../images/real.png'); }</style>`;
      const html = renderCss({ theme: cssTheme({ apiVersion, body }), standalone });
      assert.ok(html.includes(encoded));
      assert.ok(html.includes(nonCss));
      assert.ok(html.includes(lookalikes));
      assert.ok(html.includes(`.real { background: url('${prefix}images/real.png'); }`));
    });

    test(`${mode} leaves unterminated CSS strings intact after resolving preceding URLs`, () => {
      const unterminated = `.broken { content: "unfinished url('../images/example.png')`;
      const body = `<style>.real { background: url('../images/real.png'); }
${unterminated}</style>`;
      const html = renderCss({ theme: cssTheme({ apiVersion, body }), standalone });
      assert.ok(html.includes(`.real { background: url('${prefix}images/real.png'); }`));
      assert.ok(html.includes(unterminated));
    });
  }

  test(`v${apiVersion ?? 1} partial previews use the same inline CSS asset policy`, () => {
    const theme = cssTheme({ apiVersion, body: "", footer: `<style>@import '../css/footer.css';</style>
<footer style="background:url('../images/footer.png')"></footer>` });
    const before = structuredClone(theme);
    const html = renderStaticPartial({ theme, partialId: "footer" });
    assert.ok(html?.includes("<style>@import '/theme-assets/inline-assets/css/footer.css';</style>"));
    assert.ok(html?.includes("style=\"background:url('/theme-assets/inline-assets/images/footer.png')\""));
    assert.deepEqual(theme, before);
  });
}
