/** Owner dispatch 2026-10-20: validation, request isolation and shared banner contracts. */
import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "parse5";
import { JSDOM } from "jsdom";
import { ValueValidationFailedError } from "@jini-ai/core/settings";
import { parsePreviewSwitcher, validatePreviewSwitcher, choosePreviewTheme, type PreviewSwitcher } from "../preview-switcher.js";
import { decoratePreviewPage } from "../preview-switcher-html.js";
import { isReservedThemePreviewPath } from "../preview-policy.js";
import type { DiscoveredTheme } from "../theme.js";

const config: PreviewSwitcher = { enabled: true, position: "top", themes: [{ themeId: "one", label: "One" }, { themeId: "two", label: "Two <sky>" }] };
const themes = config.themes.map(({ themeId }) => ({ status: "valid", manifest: { id: themeId } })) as DiscoveredTheme[];

test("preview setting validates the whole roster, active membership, duplicates, bounds and shape", () => {
  assert.deepEqual(validatePreviewSwitcher({ value: config, themes, activeThemeId: "one" }), config);
  for (const value of [null, {}, { ...config, position: "bottom" }, { ...config, enabled: "true" },
    { ...config, extra: true }, { ...config, themes: [config.themes[0]] }, { ...config, themes: Array(9).fill(config.themes[0]) },
    { ...config, themes: [config.themes[0], config.themes[0]] }, { ...config, themes: [config.themes[0], { themeId: "absent", label: "No" }] },
    { ...config, themes: [config.themes[0], { themeId: "two", label: " " }] },
    { ...config, themes: [config.themes[0], { themeId: "two", label: "a".repeat(81) }] },
    { ...config, themes: [config.themes[0], { themeId: "../two", label: "Two" }] },
    { ...config, themes: [config.themes[0], { themeId: "two", label: "Two", key: "x" }] }]) {
    assert.throws(() => validatePreviewSwitcher({ value, themes, activeThemeId: "one" }), ValueValidationFailedError);
  }
  assert.throws(() => validatePreviewSwitcher({ value: config, themes, activeThemeId: "three" }));
  assert.deepEqual(parsePreviewSwitcher({ value: { enabled: false, position: "top", themes: [] } }).themes, []);
  const eight = Array.from({ length: 8 }, (_, i) => ({ themeId: `t${i}`, label: `Theme ${i}` }));
  assert.equal(parsePreviewSwitcher({ value: { ...config, themes: eight } }).themes.length, 8);
});

test("query wins over cookie; reset, unknown and disabled select normal theme", () => {
  const choose = (options: { query?: string; cookie?: string }) => choosePreviewTheme({ config, activeThemeId: "one", ...options });
  assert.equal(choose({ query: "two" }).themeId, "two");
  assert.equal(choose({ cookie: "two" }).themeId, "two");
  assert.equal(choose({ query: "unknown", cookie: "two" }).themeId, "one");
  assert.equal(choose({ query: "reset", cookie: "two" }).reset, true);
  assert.equal(choosePreviewTheme({ config: { ...config, enabled: false }, activeThemeId: "one", query: "two" }).themeId, "one");
});

test("one banner covers live and static, escapes labels and canonicalizes preview documents", () => {
  const html = '<!doctype html><html><head><link href="/wrong?theme=two" rel="canonical"><meta name="robots" content="index"></head><body><a href="/about?q=1#x">About</a><a href="next">Next</a><a href="https://site.test/help">Help</a><a href="//elsewhere.test/x">External</a><script>const sample="<a href=\'/fake\'>";</script></body></html>';
  const input = { html, config, activeThemeId: "one", currentThemeId: "two", path: "/about", origin: "https://site.test", preview: true };
  const live = decoratePreviewPage({ ...input, delivery: "live" });
  assert.match(live, /\?theme=two/);
  assert.match(live, /aria-current="true"/);
  assert.match(live, /Two &lt;sky&gt;/);
  assert.match(live, /href="https:\/\/site.test\/about" rel="canonical"|rel="canonical" href="https:\/\/site.test\/about"/);
  assert.doesNotMatch(live, /localStorage|https:\/\/.*\.js/);
  assert.match(live, /shadowrootmode="open"/);
  assert.match(live, /prefers-reduced-motion/);
  assert.match(live, /--tovu-theme-preview-height/);
  const output = decoratePreviewPage({ ...input, delivery: "static" });
  assert.match(output, /name="robots" content="noindex"/);
  assert.match(output, /href="\/_themes\/two\/about\?q=1#x"/);
  assert.match(output, /href="\/_themes\/two\/next"/);
  assert.match(output, /href="\/_themes\/two\/help"/);
  assert.match(output, /href="\/about"[^>]*>One/);
  assert.match(output, /href="\/\/elsewhere.test\/x"/);
  assert.match(output, /const sample="<a href='\/fake'>"/);
  assert.ok(parse(output));
  assert.equal(decoratePreviewPage({ ...input, config: { ...config, enabled: false }, delivery: "live" }), html);
});

test("banner script isolates controls and offsets fixed chrome and body without theme selectors", t => {
  const html = decoratePreviewPage({ html: '<html><head><style>nav,a{display:none!important}</style><script>const headString="</head>";</script></head><body><header style="position:fixed;top:0">Header</header><script>const bodyString="</body>";</script></body></html>',
    config, activeThemeId: "one", currentThemeId: "two", path: "/", origin: "https://site.test", preview: true, delivery: "live" });
  const dom = new JSDOM(html, { runScripts: "dangerously", beforeParse(window) {
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ height: 44, width: 375, top: 0, left: 0, right: 375, bottom: 44, x: 0, y: 0, toJSON: () => ({}) });
    // jsdom ignores CSSStyleSheet.disabled when building computed styles. Simulate the body
    // padding a browser reads while the preview spacing sheet is disabled.
    const getComputedStyle = window.getComputedStyle.bind(window);
    window.getComputedStyle = (element, pseudoElement) => {
      const style = getComputedStyle(element, pseudoElement);
      const spacing = window.document.querySelector<HTMLStyleElement>("#tovu-theme-preview-spacing");
      if (element === window.document.body && spacing?.sheet?.disabled) {
        Object.defineProperty(style, "paddingTop", { value: "0px" });
      }
      return style;
    };
  } });
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  const host = doc.querySelector(".tovu-theme-preview-host")!;
  assert.ok(host.shadowRoot);
  assert.equal(host.shadowRoot.querySelectorAll("a[href]").length, 2);
  assert.equal(host.shadowRoot.querySelector("[aria-current]")?.textContent, "Two <sky>");
  assert.equal(doc.documentElement.style.getPropertyValue("--tovu-theme-preview-height"), "44px");
  // Literal values, not var(): a theme overriding the variable must not pull content under the bar.
  assert.match(doc.body.style.paddingTop, /44px/);
  assert.equal(doc.body.style.getPropertyPriority("padding-top"), "important");
  assert.equal(doc.querySelector("header")!.style.top, "44px");
  assert.equal(doc.querySelectorAll(".tovu-theme-preview-host").length, 1);
  assert.ok(doc.head.querySelector('link[rel="canonical"]'));
  assert.match(html, /overflow-x:auto/);
  assert.match(html, /bodyString="<\/body>"/);
});

test("a workspace whose ledger never registered the setting reads as disabled", async () => {
  const { InMemorySettingsRepo } = await import("@jini-ai/core/settings");
  const { readPreviewSwitcher } = await import("../preview-switcher.js");
  assert.deepEqual(await readPreviewSwitcher({ settingsRepo: new InMemorySettingsRepo(), workspaceId: "ws", themes, activeThemeId: "one" }),
    { enabled: false, themes: [], position: "top" });
});

test("navigation rewriting leaves rel-less links, hrefless and fragment anchors and unparseable URLs alone; origin-less pages canonicalize to a path", () => {
  const html = '<!doctype html><html><head><link href="/feed.xml"><link rel="alternate canonical" href="/old"><meta name="googlebot" content="index"><meta name="description" content="d"></head><body><a name="top">Top</a><a href="#top">Jump</a><a href="http://[broken">Broken</a><a href="/theme-assets/x.css">Asset</a><a href="/blog?theme=one&amp;p=2">Blog</a></body></html>';
  const out = decoratePreviewPage({ html, config, activeThemeId: "one", currentThemeId: "two", path: "/about?theme=two&x=1", preview: true, delivery: "static" });
  assert.match(out, /<link href="\/feed.xml">/, "a link without rel is kept");
  assert.doesNotMatch(out, /href="\/old"/, "a canonical among several rel tokens is replaced");
  assert.doesNotMatch(out, /name="googlebot"/, "a googlebot override is dropped in a static preview");
  assert.match(out, /name="description"/, "other meta tags are kept");
  assert.match(out, /<a name="top">Top<\/a>/);
  assert.match(out, /<a href="#top">Jump<\/a>/);
  assert.match(out, /<a href="http:\/\/\[broken">Broken<\/a>/);
  assert.match(out, /<a href="\/theme-assets\/x.css">Asset<\/a>/);
  assert.match(out, /<a href="\/_themes\/two\/blog\?p=2">Blog<\/a>/);
  assert.match(out, /<link rel="canonical" href="\/about\?x=1">/, "no origin: a path-only canonical without the theme query");
  const live = decoratePreviewPage({ html, config, activeThemeId: "one", currentThemeId: "one", path: "/", preview: false, delivery: "live" });
  assert.match(live, /name="googlebot"/, "robots overrides stay outside a static preview");
  assert.doesNotMatch(live, /noindex/);
  assert.match(live, /<a href="\/blog\?theme=one&amp;p=2">Blog<\/a>/, "live delivery never rewrites navigation");
});

test("preview reserves admin and API route segments but not lookalike theme page names", () => {
  for (const pathname of ["/admin", "/AdMiN/themes", "/API", "/api/posts"]) {
    assert.equal(isReservedThemePreviewPath({ pathname }), true, pathname);
  }
  for (const pathname of ["/administrator", "/apiary", "/news/api", "/"]) {
    assert.equal(isReservedThemePreviewPath({ pathname }), false, pathname);
  }
});

for (const [name, value] of [
  ["array configuration", []],
  ["string configuration", "enabled"],
  ["non-array themes", { ...config, themes: {} }],
  ["disabled singleton", { ...config, enabled: false, themes: [config.themes[0]] }],
  ["null theme", { ...config, themes: [config.themes[0], null] }],
  ["array theme", { ...config, themes: [config.themes[0], []] }],
  ["numeric theme id", { ...config, themes: [config.themes[0], { themeId: 2, label: "Two" }] }],
  ["empty theme id", { ...config, themes: [config.themes[0], { themeId: "", label: "Two" }] }],
  ["reserved reset id", { ...config, themes: [config.themes[0], { themeId: "reset", label: "Reset" }] }],
  ["129-character theme id", { ...config, themes: [config.themes[0], { themeId: "a".repeat(129), label: "Long" }] }],
  ["non-string label", { ...config, themes: [config.themes[0], { themeId: "two", label: 2 }] }],
] as const) {
  test(`preview parsing rejects ${name} with an actionable validation error`, () => {
    assert.throws(() => parsePreviewSwitcher({ value }), (error: unknown) =>
      error instanceof ValueValidationFailedError && error.message ===
      "Theme preview requires enabled (boolean), position 'top', and 2..8 unique installed themes with themeId and a non-empty label (max 80 characters), including the active theme. Disabled defaults may have an empty theme list.");
  });
}

test("preview parsing accepts boundary-length ids and labels, trims labels and retains a disabled roster", () => {
  const value = { enabled: false, position: "top", themes: [
    { themeId: "A", label: "  First  " }, { themeId: "a".repeat(126) + "_-", label: "x".repeat(80) },
  ] };
  assert.deepEqual(parsePreviewSwitcher({ value }), { enabled: false, position: "top", themes: [
    { themeId: "A", label: "First" }, { themeId: "a".repeat(126) + "_-", label: "x".repeat(80) },
  ] });
  assert.equal(value.themes[0].label, "  First  ", "parsing must not mutate the stored input");
});

for (const invalidId of ["one", "two", "three"]) {
  test(`preview validation refuses an installed but invalid theme (${invalidId}) anywhere in the roster`, () => {
    const entries = [{ themeId: "one", label: "One" }, { themeId: "two", label: "Two" }, { themeId: "three", label: "Three" }];
    const roster = entries.map(({ themeId }) => ({ ...themes[0], manifest: { ...themes[0].manifest, id: themeId },
      status: themeId === invalidId ? "invalid" as const : "valid" as const }));
    assert.throws(() => validatePreviewSwitcher({ value: { ...config, themes: entries }, themes: roster, activeThemeId: "one" }),
      (error: unknown) => error instanceof ValueValidationFailedError && error.message.includes("unique installed themes"));
  });
}

test("preview selection reports persistence and preview flags for query, cookie, reset and empty query", () => {
  assert.deepEqual(choosePreviewTheme({ config, activeThemeId: "one", query: "two", cookie: "one" }),
    { themeId: "two", cookie: "two", reset: false, preview: true });
  assert.deepEqual(choosePreviewTheme({ config, activeThemeId: "one", cookie: "two" }),
    { themeId: "two", cookie: undefined, reset: false, preview: true });
  assert.deepEqual(choosePreviewTheme({ config, activeThemeId: "one", query: "reset", cookie: "two" }),
    { themeId: "one", reset: true, preview: true });
  assert.deepEqual(choosePreviewTheme({ config, activeThemeId: "one", query: "", cookie: "two" }),
    { themeId: "one", reset: false, preview: false });
  assert.deepEqual(choosePreviewTheme({ config: { ...config, enabled: false }, activeThemeId: "one", query: "reset" }),
    { themeId: "one", reset: false, preview: false });
});

test("static preview metadata preserves nameless meta and replaces only canonical and crawler directives", t => {
  const html = '<head><link href="/feed"><link rel="alternate CANONICAL" href="/stale">' +
    '<meta content="unnamed"><meta name="ROBOTS" content="index"><meta name="Googlebot" content="follow">' +
    '<meta name="description" content="Keep this"></head><body><a id="article" href="next?theme=one&amp;q=2#part">Read</a></body>';
  const dom = new JSDOM(decoratePreviewPage({ html, config, activeThemeId: "one", currentThemeId: "two",
    path: "/blog?theme=two&lang=fr", preview: true, delivery: "static" }));
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  assert.deepEqual(Array.from(doc.head.querySelectorAll("link"), link => [link.getAttribute("rel"), link.getAttribute("href")]),
    [[null, "/feed"], ["canonical", "/blog?lang=fr"]]);
  assert.deepEqual(Array.from(doc.head.querySelectorAll("meta"), meta => [meta.getAttribute("name"), meta.getAttribute("content")]),
    [[null, "unnamed"], ["description", "Keep this"], ["robots", "noindex"]]);
  assert.equal(doc.querySelector("#article")?.getAttribute("href"), "/_themes/two/next?q=2#part");
});

test("the active static theme keeps normal navigation and authored robots metadata", t => {
  const dom = new JSDOM(decoratePreviewPage({
    html: '<head><meta name="robots" content="index,follow"></head><body><a id="article" href="/news?q=1#part">Read</a></body>',
    config, activeThemeId: "one", currentThemeId: "one", path: "/news", preview: false, delivery: "static",
  }));
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  assert.equal(doc.querySelector("#article")?.getAttribute("href"), "/news?q=1#part");
  assert.deepEqual(Array.from(doc.querySelectorAll('meta[name="robots"]'), meta => meta.getAttribute("content")), ["index,follow"]);
  assert.equal(doc.querySelector('link[rel="canonical"]')?.getAttribute("href"), "/news");
  const template = doc.querySelector<HTMLTemplateElement>(".tovu-theme-preview-host template");
  assert.deepEqual(Array.from(template!.content.querySelectorAll("a"), a => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")]),
    [["One", "/news", "true"], ["Two <sky>", "/_themes/two/news", null]]);
});
