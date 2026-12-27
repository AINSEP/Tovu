import assert from "node:assert/strict";
import test from "node:test";

import { renderStaticPage } from "../static-render.js";
import type { DiscoveredTheme } from "../theme.js";

const STYLESHEET_SENTINEL = '<link rel="stylesheet" href="../css/styles.css" />';

function makeTheme(pageHtml: string): DiscoveredTheme {
  return {
    manifest: { id: "sentinel-test", name: "Sentinel Test", version: "1.0.0", tier: "static", engine: 1 },
    dir: "/fake",
    tokens: { "--color": "red" },
    tokensLight: { "--color": "white" },
    templates: {},
    liquidTemplates: {},
    handlebarsTemplates: {},
    pages: { index: pageHtml },
    partials: {},
    css: "",
    source: "site",
    status: "valid",
    errors: [],
  };
}

test("a static page missing the token stylesheet sentinel puts both palettes in the head and warns", () => {
  const source = "<!doctype html>\n<html><head></head><body>untokened</body></html>";
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args);

  try {
    const rendered = renderStaticPage({ theme: makeTheme(source), pageId: "index" });
    assert.equal(rendered, source.replace("</head>", '<style>\n:root {\n  --color: red;\n}\n:root[data-theme="light"] {\n  --color: white;\n}\n</style>\n</head>'));
    assert.deepEqual(warnings, [
      [
        "[theme] static page 'sentinel-test/index' is missing the exact token stylesheet sentinel; design tokens were inserted in the document head",
      ],
    ]);
  } finally {
    console.warn = originalWarn;
  }
});

test("a static page carrying the sentinel retains the existing byte-for-byte render output", () => {
  const source = `<!doctype html>
<html>
<head>
${STYLESHEET_SENTINEL}
</head>
<body>tokened</body>
</html>`;

  assert.equal(
    renderStaticPage({ theme: makeTheme(source), pageId: "index" }),
    `<!doctype html>
<html>
<head>
<style>
:root {
  --color: red;
}
:root[data-theme="light"] {
  --color: white;
}
</style>
<link rel="stylesheet" href="/theme-assets/sentinel-test/css/styles.css" />
</head>
<body>tokened</body>
</html>`
  );
});

test("a page id the theme does not have renders null (the caller's fallback body), with no override", () => {
  assert.equal(renderStaticPage({ theme: makeTheme("<html></html>"), pageId: "missing" }), null);
});

test("an explicitly empty HTML override renders empty content rather than the saved page", (t) => {
  const warnings = t.mock.method(console, "warn", () => undefined);
  assert.equal(renderStaticPage({ theme: makeTheme("<main>Saved content</main>"), pageId: "index", htmlOverride: "" }), "");
  assert.deepEqual(warnings.mock.calls.map(call => call.arguments), [[
    "[theme] static page 'sentinel-test/index' is missing the exact token stylesheet sentinel; design tokens were not injected",
  ]]);
});

test("the default color mode preserves html attributes and respects an authored mode", (t) => {
  t.mock.method(console, "warn", () => undefined);
  const theme = makeTheme('<html lang="fr"><body>Content</body></html>');
  theme.manifest = { ...theme.manifest, defaultMode: "light" };
  assert.equal(renderStaticPage({ theme, pageId: "index" }),
    '<html lang="fr" data-theme="light"><body>Content</body></html>');
  assert.equal(renderStaticPage({ theme, pageId: "index", htmlOverride: '<html lang="fr" data-theme="dark"><body>Content</body></html>' }),
    '<html lang="fr" data-theme="dark"><body>Content</body></html>');
});

test("page links route home and sibling pages while preserving path-qualified and fragment links", (t) => {
  t.mock.method(console, "warn", () => undefined);
  const theme = makeTheme('<a href="index.html">Home</a><a href="about-us.html">About</a>' +
    '<a href="nested/about.html">Nested</a><a href="#about">Section</a>');
  assert.equal(renderStaticPage({ theme, pageId: "index" }),
    '<a href="/">Home</a><a href="/about-us">About</a><a href="nested/about.html">Nested</a><a href="#about">Section</a>');
});

test("commented stylesheets and script examples cannot consume the palette", (t) => {
  t.mock.method(console, "warn", () => undefined);
  const examples = `<!-- ${STYLESHEET_SENTINEL} --><script>const end = "</head>";</script>`;
  for (const link of ["", STYLESHEET_SENTINEL]) {
    const source = `<html><head>${examples}${link}</head><body></body></html>`;
    const html = renderStaticPage({ theme: makeTheme(source), pageId: "index" });
    assert.ok(html?.includes('</script><style>\n:root {\n  --color: red;\n}\n:root[data-theme="light"] {\n  --color: white;'), "The rendered page includes default and light theme tokens after the script");
  }
});
