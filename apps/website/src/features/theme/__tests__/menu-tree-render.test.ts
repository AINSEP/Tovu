import assert from "node:assert/strict";
import test from "node:test";
import { parse, type DefaultTreeAdapterTypes } from "parse5";

import { renderStaticPage, renderStaticPartial } from "../static-render.js";
import { injectMenuEmbeds, scanMenuEmbedIds, type StaticMenuItem } from "../static-render-menus.js";
import type { DiscoveredTheme } from "../theme.js";
import { withoutVisitorToolMarks } from "./visitor-tool-marks.fixture.js";

/**
 * @file `renderMenuTree`'s tree-variant rendering, plus the malformed-config and label-escaping
 * guarantees `theme-pages-render.canary.test.ts`'s real-theme sweep structurally cannot exercise (a
 * real theme doesn't ship malformed JSON or an XSS payload as a menu label).
 *
 * Deliberately its own file, not restored into `static-render.test.ts` (deleted 2026-08-11): that
 * file's fixtures were written against an intermediate point of the 2026-08-10 marker-spine
 * unification, where a marker carried separate `data-embed-type`/`data-embed-id` attributes plus an
 * optional `data-embed-config` for extras. The design was collapsed further, before this session, to
 * ONE `data-embed-config='{"type":...,"id":...}'` attribute (`src/Jini/packages/cms/src/widgets/markers/marker.ts`'s
 * `MARKER_PATTERN`, confirmed against the real `content/themes/static/basic/nav.html` on disk) without
 * static-render.test.ts being updated to match — every fixture in that file used an attribute shape
 * `scanEmbedMarkers` no longer recognizes at all, so its assertions were failing (or, per two
 * independent handoffs, some path through it hung outright) regardless of what they claimed to
 * certify. Every fixture below uses the CURRENT single-attribute spelling, the same
 * `theme-slot-honors-current-page.test.ts` and `theme-pages-render.canary.test.ts` already use.
 */

function findElement(node: DefaultTreeAdapterTypes.Node, tag: string): DefaultTreeAdapterTypes.Element | undefined {
  if ("tagName" in node && node.tagName === tag) return node;
  if ("childNodes" in node) {
    for (const child of node.childNodes) {
      const found = findElement(child, tag);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * `renderStaticPage` minus the visitor tool marks (see `visitor-tool-marks.fixture.ts`), so the
 * byte-exact assertions below keep pinning the menu's own markup. Raw output is used where the marks
 * themselves are under test.
 */
function renderMarkup(args: Parameters<typeof renderStaticPage>[0]): string | null {
  return withoutVisitorToolMarks(renderStaticPage(args));
}

const HEADER_ID = "menu-header-nav";

function items(...entries: Array<Partial<StaticMenuItem> & { label: string }>): StaticMenuItem[] {
  return entries.map((e) => ({ href: null, available: true, isCurrent: false, children: [], ...e }));
}

function makeTheme(pageHtml: string): DiscoveredTheme {
  return {
    manifest: { id: "t", name: "T", version: "1.0.0", tier: "static", engine: 1 },
    dir: "/fake",
    tokens: {},
    tokensLight: {},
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

/** A single header-nav marker with no `variant` — the flat-render default. */
function flatTheme(): DiscoveredTheme {
  return makeTheme(`<html><body><nav data-embed-config='{"type":"menu","id":"${HEADER_ID}"}'></nav></body></html>`);
}

/** Same marker, opted into nested rendering via `variant: "tree"`. */
function treeTheme(fallback = ""): DiscoveredTheme {
  return makeTheme(
    `<html><body><nav data-embed-config='{"type":"menu","id":"${HEADER_ID}","variant":"tree"}'>${fallback}</nav></body></html>`
  );
}

test("a marker WITHOUT the tree variant still gets flat <a> output, byte-identical", () => {
  const html = renderMarkup({
    theme: flatTheme(),
    pageId: "index",
    menus: { [HEADER_ID]: items({ label: "Docs", href: "/docs" }) },
  });
  assert.ok(html?.includes('<a href="/docs">Docs</a>'));
  assert.ok(!html?.includes("<ul"), "no list wrapper — .main-nav's flex layout depends on bare anchors");
});

test("the tree variant emits nested <ul>/<li> with depth classes", () => {
  const html = renderMarkup({
    theme: treeTheme(),
    pageId: "index",
    menus: {
      [HEADER_ID]: items({
        label: "Themes",
        href: "#themes",
        children: items({ label: "Tokens", href: "#tokens" }),
      }),
    },
  });
  assert.ok(html?.includes('<ul class="menu-list depth-0">'));
  assert.ok(html?.includes('<ul class="menu-list depth-1">'));
  assert.ok(html?.includes('<a href="#tokens">Tokens</a>'));
  assert.match(html ?? "", /class="menu-item depth-0 has-children"/);
  assert.ok(html);
  const nav = findElement(parse(html), "nav");
  assert.ok(nav);
  const root = findElement(nav, "ul");
  assert.ok(root);
  const parents = root.childNodes.filter((node): node is DefaultTreeAdapterTypes.Element => "tagName" in node && node.tagName === "li");
  assert.equal(parents.length, 1);
  const parent = parents[0];
  assert.equal(findElement(parent, "a")?.attrs.find(({ name }) => name === "href")?.value, "#themes");
  const submenu = parent.childNodes.find((node): node is DefaultTreeAdapterTypes.Element => "tagName" in node && node.tagName === "ul");
  assert.ok(submenu, "the child list belongs directly to the Themes item");
  assert.equal(submenu.attrs.find(({ name }) => name === "class")?.value, "menu-list depth-1");
  const child = findElement(submenu, "li");
  assert.ok(child);
  assert.equal(findElement(child, "a")?.attrs.find(({ name }) => name === "href")?.value, "#tokens");
});

test("isCurrent and isActive become distinct class hooks", () => {
  const html = renderMarkup({
    theme: treeTheme(),
    pageId: "index",
    menus: {
      [HEADER_ID]: items({
        label: "Themes",
        href: "#themes",
        isActive: true,
        children: items({ label: "Tokens", href: "#tokens", isCurrent: true, isActive: true }),
      }),
    },
  });
  assert.match(html ?? "", /class="menu-item depth-0 has-children is-active"/);
  assert.match(html ?? "", /class="menu-item depth-1 is-current is-active"/);
  assert.ok(html?.includes('aria-current="page"'));
});

test("an unavailable BRANCH stays as inert text so its children survive", () => {
  const html = renderMarkup({
    theme: treeTheme(),
    pageId: "index",
    menus: {
      [HEADER_ID]: items({
        label: "Trashed Section",
        href: null,
        available: false,
        children: items({ label: "Still Here", href: "#still-here" }),
      }),
    },
  });
  assert.ok(html?.includes('<span class="menu-item-label">Trashed Section</span>'));
  assert.ok(html?.includes('<a href="#still-here">Still Here</a>'), "the subtree must not be deleted with its parent");
});

test("an unavailable LEAF is omitted entirely, never a dead link", () => {
  const html = renderMarkup({
    theme: treeTheme(),
    pageId: "index",
    menus: {
      [HEADER_ID]: items({ label: "Gone", href: null, available: false }, { label: "Fine", href: "#fine" }),
    },
  });
  assert.ok(!html?.includes("Gone"));
  assert.ok(html?.includes('<a href="#fine">Fine</a>'));
});

test("authored cssClass, description and icon reach the markup", () => {
  const html = renderMarkup({
    theme: treeTheme(),
    pageId: "index",
    menus: {
      [HEADER_ID]: items({
        label: "Tokens",
        href: "#tokens",
        attrs: { cssClass: "is-new", description: "Design variables", icon: "swatch" },
      }),
    },
  });
  assert.match(html ?? "", /class="menu-item depth-0 is-new"/);
  assert.ok(html?.includes('<span class="menu-item-desc">Design variables</span>'));
  assert.ok(html?.includes('data-icon="swatch"'));
});

test("authored rel and openInNewTab reach the <a> tag — previously read nowhere despite being declared on NavItemAttrs alongside cssClass/description/icon", () => {
  const html = renderMarkup({
    theme: treeTheme(),
    pageId: "index",
    menus: {
      [HEADER_ID]: items({
        label: "External",
        href: "https://example.com",
        attrs: { rel: "nofollow", openInNewTab: true },
      }),
    },
  });
  // Corrected 11-02 (owner rel policy): a new-tab link always carries noopener noreferrer; the old
  // expectation pinned `target="_blank"` without them.
  assert.ok(html?.includes('<a href="https://example.com" rel="nofollow noopener noreferrer" target="_blank">External</a>'), html ?? "null");
});

// Bug class (11-02 o4): the static menu renderers added target=_blank with no noopener, so a menu
// link opened in a new tab could reach back through window.opener. Every variant must add it.
for (const [variant, theme] of [["tree", treeTheme], ["flat", flatTheme]] as const) {
  test(`${variant} variant: a new-tab link with no authored rel still gets rel="noopener noreferrer"`, () => {
    const html = renderMarkup({
      theme: theme(),
      pageId: "index",
      menus: { [HEADER_ID]: items({ label: "External", href: "https://example.com", attrs: { openInNewTab: true } }) },
    });
    assert.match(html ?? "", /<a href="https:\/\/example\.com" rel="noopener noreferrer" target="_blank"/);
  });
}

test("the FLAT variant honors authored rel and openInNewTab too — the admin menu editor's 'Open in new tab' must not silently do nothing on a flat nav/footer", () => {
  const html = renderMarkup({
    theme: flatTheme(),
    pageId: "index",
    menus: {
      [HEADER_ID]: items({
        label: "External",
        href: "https://example.com",
        attrs: { rel: 'nofollow"><script>x</script>', openInNewTab: true },
      }),
    },
  });
  assert.ok(
    html?.includes('<a href="https://example.com" rel="nofollow&quot;&gt;&lt;script&gt;x&lt;/script&gt; noopener noreferrer" target="_blank">External</a>'),
    html ?? "null"
  );
});

test("an item with no attrs at all still renders the plain <a>, no stray rel/target/class", () => {
  const html = renderMarkup({
    theme: treeTheme(),
    pageId: "index",
    menus: { [HEADER_ID]: items({ label: "Plain", href: "/plain" }) },
  });
  assert.ok(html?.includes('<a href="/plain">Plain</a>'));
});

test("a tree that renders to nothing leaves the marker's authored fallback alone", () => {
  const html = renderMarkup({
    theme: treeTheme("FALLBACK"),
    pageId: "index",
    menus: { [HEADER_ID]: items({ label: "Gone", href: null, available: false }) },
  });
  assert.ok(html?.includes("FALLBACK"), "an empty render must never blank the marker");
});

test("menu link labels and hrefs are HTML-escaped", () => {
  const html = renderMarkup({
    theme: flatTheme(),
    pageId: "index",
    menus: { [HEADER_ID]: items({ label: "<script>alert(1)</script>", href: '/x"y' }) },
  });
  assert.ok(!html?.includes("<script>alert(1)</script>"));
  assert.ok(html?.includes("&lt;script&gt;"));
  assert.ok(html?.includes("/x&quot;y"));
});

/**
 * The above proves escaping only for the FLAT path (`renderMenuLinks`). This proves it for the TREE
 * path (`menuItemBody`/`menuItemInnerHtml`/`menuItemLinkAttrs`) — the functions the batch-G
 * complexity refactor actually split out of the original `menuItemBody`. Every `treeTheme()` test
 * above this point asserts that an AUTHORED value passes through; none used a hostile one, so the
 * tree path's escaping was unproven by any test until this one, even though a source read shows it
 * calls the same `escapeHtml()` (this file's own `static-render.ts:159-166`) the flat path does.
 *
 * `label`/`description` are BODY-context sinks (`>${escapeHtml(x)}<`) — a raw `<`/`>` breaking out of
 * the surrounding element is the risk. `href`/`icon`'s `data-icon`/`rel` are ATTRIBUTE-context sinks
 * (`="${escapeHtml(x)}"`) — a raw `"` closing the attribute early and injecting a new one onto the
 * SAME tag is the risk that a body-only escaping bug could miss, so each attribute-sink payload below
 * leads with `">` specifically to attempt exactly that break-out.
 */
test("tree path (menuItemBody): label/description (body sinks) and href/icon/rel (attribute sinks) are all HTML-escaped — hostile input never breaks out of its sink", () => {
  const label = '<script>alert("label")</script>';
  const description = "<img src=x onerror=alert('description')>";
  const icon = '"><svg onload=alert(1)>';
  const href = '/x"><script>alert("href")</script>';
  const rel = 'noopener"><script>alert("rel")</script>';

  const raw = renderStaticPage({
    theme: treeTheme(),
    pageId: "index",
    menus: {
      [HEADER_ID]: items({ label, href, attrs: { description, icon, rel } }),
    },
  });
  // The visitor tool mark is one more attribute sink for the label: it must be escaped too.
  assert.ok(raw?.includes(' data-tooldescription="&lt;script&gt;alert(&quot;label&quot;)&lt;/script&gt;" data-tool-action="navigate"'), raw ?? "null");
  const html = withoutVisitorToolMarks(raw);

  // Negative check first, independent of the exact-string assertion below: none of the raw payloads
  // may survive unescaped ANYWHERE on the page — this catches a leak even if the positive assertion
  // below has a typo.
  assert.ok(!raw?.includes('<script>alert("label")</script>'), "label must not reach the page as a live <script> tag");
  assert.ok(!raw?.includes("<img src=x onerror=alert('description')>"), "description must not reach the page as a live <img> tag");
  assert.ok(!raw?.includes("<svg onload=alert(1)>"), "icon's data-icon value must not break out of its attribute into a live <svg> tag");
  assert.ok(!raw?.includes('<script>alert("href")</script>'), "href must not break out of its attribute into a live <script> tag");
  assert.ok(!raw?.includes('<script>alert("rel")</script>'), "rel must not break out of its attribute into a live <script> tag");

  // Positive check: the exact escaped bytes `escapeHtml()` must produce, reconstructed in place —
  // proves correct encoding, not merely absence of the raw payload.
  const expectedInner =
    '<span class="menu-item-icon" data-icon="&quot;&gt;&lt;svg onload=alert(1)&gt;"></span>' +
    '&lt;script&gt;alert(&quot;label&quot;)&lt;/script&gt;' +
    "<span class=\"menu-item-desc\">&lt;img src=x onerror=alert(&#39;description&#39;)&gt;</span>";
  const expectedHref = '/x&quot;&gt;&lt;script&gt;alert(&quot;href&quot;)&lt;/script&gt;';
  const expectedRel = 'noopener&quot;&gt;&lt;script&gt;alert(&quot;rel&quot;)&lt;/script&gt;';
  const expectedAnchor = `<a href="${expectedHref}" rel="${expectedRel}">${expectedInner}</a>`;

  assert.ok(html?.includes(expectedAnchor), `expected exact escaped anchor markup, got:\n${html}`);
});

/**
 * `attrs.cssClass` is the one authored attribute-context sink the test above does not cover: it lands
 * in the `<li class="...">` list, and the docs-prev-next pager (`pages.ts`) concatenates it onto its
 * own `docs-pager-*` hook — so a `"` in it closed the class attribute and injected a live handler.
 */
test("tree path (menuItemClasses): authored cssClass is HTML-escaped inside the <li> class attribute", () => {
  const html = renderMarkup({
    theme: treeTheme(),
    pageId: "index",
    menus: {
      [HEADER_ID]: items({ label: "Docs", href: "/docs", attrs: { cssClass: 'x" onmouseover="alert(1)' } }),
    },
  });

  assert.ok(!html?.includes('onmouseover="alert(1)"'), `cssClass must not break out of the class attribute, got:\n${html}`);
  assert.ok(
    html?.includes('<li class="menu-item depth-0 x&quot; onmouseover=&quot;alert(1)">'),
    `expected the exact escaped class list, got:\n${html}`
  );
});

/**
 * The flat and tree paths call the exact same `escapeHtml()` on the two fields they share (label,
 * href) — this proves it end to end rather than trusting the source read, since this repo has THREE
 * render paths that are documented to diverge elsewhere (`reference_tovu_three_render_paths_diverge`)
 * and "the source calls the same function" has already been an unreliable argument on its own today.
 */
test("tree and flat paths escape the SAME label/href value byte-identically — not two independently-drifting copies", () => {
  const label = '<script>alert(1)</script>';
  const href = '/x"y';

  const flatHtml = renderMarkup({
    theme: flatTheme(),
    pageId: "index",
    menus: { [HEADER_ID]: items({ label, href }) },
  });
  const treeHtml = renderMarkup({
    theme: treeTheme(),
    pageId: "index",
    menus: { [HEADER_ID]: items({ label, href }) },
  });

  const expectedEscapedLabel = "&lt;script&gt;alert(1)&lt;/script&gt;";
  const expectedEscapedHrefAttr = 'href="/x&quot;y"';

  assert.ok(flatHtml?.includes(expectedEscapedLabel));
  assert.ok(treeHtml?.includes(expectedEscapedLabel));
  assert.ok(flatHtml?.includes(expectedEscapedHrefAttr));
  assert.ok(treeHtml?.includes(expectedEscapedHrefAttr));
});

/**
 * G3 — `escapeHtml` alone never inspects a URL's scheme, so a menu item's `href` (operator-authored,
 * reaches every visitor) could smuggle an executable scheme into public HTML before `safeHref` (this
 * file) existed. Every entry here is exercised against BOTH render paths below, since both were
 * equally exposed before this fix — a scheme guard added to only one path would have just moved the
 * gap, not closed it.
 */
const MALICIOUS_HREF_SCHEMES: readonly string[] = [
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
  "//evil.example",
  "/\\evil.example",
  // A protocol-relative href is off-origin whatever its host: not even a placeholder host the href
  // standard once resolved against (the retired copies' own, or Jini's), nor either default-port spelling.
  "//tovu-safehref.invalid/x",
  "/\\tovu-safehref.invalid/x",
  "//tovu-safehref.invalid:80/x",
  "//tovu-safehref.invalid:443/x",
  "//safehref.invalid/x",
];

/** Every href shape a real menu link legitimately uses — a scheme guard that breaks these is a worse
 *  outcome than the vulnerability it closes (this dispatch's own words). */
const LEGITIMATE_HREFS: readonly string[] = ["/about", "https://example.com", "mailto:hello@example.com", "#anchor"];

test("flat path (renderMenuLinks): every malicious href scheme collapses to '#', never reaches the page", () => {
  for (const hostileHref of MALICIOUS_HREF_SCHEMES) {
    const html = renderMarkup({
      theme: flatTheme(),
      pageId: "index",
      menus: { [HEADER_ID]: items({ label: "X", href: hostileHref }) },
    });
    assert.ok(html?.includes('<a href="#"'), `expected '${hostileHref}' to collapse to href="#", got:\n${html}`);
    assert.ok(!html?.includes(`href="${hostileHref}"`), `'${hostileHref}' must never reach the page verbatim`);
  }
});

test("flat path (renderMenuLinks): every legitimate href passes through unchanged", () => {
  for (const href of LEGITIMATE_HREFS) {
    const html = renderMarkup({
      theme: flatTheme(),
      pageId: "index",
      menus: { [HEADER_ID]: items({ label: "X", href }) },
    });
    assert.ok(html?.includes(`href="${href}"`), `expected '${href}' to pass through unchanged, got:\n${html}`);
  }
});

test("flat path (renderMenuLinks): a root-relative href the URL parser rejects ('//a b') collapses to '#' instead of throwing", () => {
  const html = renderMarkup({
    theme: flatTheme(),
    pageId: "index",
    menus: { [HEADER_ID]: items({ label: "X", href: "//a b" }) },
  });
  assert.equal(html, `<html><body><nav data-embed-config='{"type":"menu","id":"${HEADER_ID}"}'><a href="#">X</a></nav></body></html>`);
});

test("tree path (menuItemBody): every malicious href scheme collapses to '#', never reaches the page", () => {
  for (const hostileHref of MALICIOUS_HREF_SCHEMES) {
    const html = renderMarkup({
      theme: treeTheme(),
      pageId: "index",
      menus: { [HEADER_ID]: items({ label: "X", href: hostileHref }) },
    });
    assert.ok(html?.includes('<a href="#"'), `expected '${hostileHref}' to collapse to href="#", got:\n${html}`);
    assert.ok(!html?.includes(`href="${hostileHref}"`), `'${hostileHref}' must never reach the page verbatim`);
  }
});

test("tree path (menuItemBody): every legitimate href passes through unchanged", () => {
  for (const href of LEGITIMATE_HREFS) {
    const html = renderMarkup({
      theme: treeTheme(),
      pageId: "index",
      menus: { [HEADER_ID]: items({ label: "X", href }) },
    });
    assert.ok(html?.includes(`href="${href}"`), `expected '${href}' to pass through unchanged, got:\n${html}`);
  }
});

test("a marker with syntactically invalid data-embed-config degrades to its authored fallback, never throws", () => {
  // parseMarkerConfig (src/Jini/packages/cms/src/widgets/markers/marker.ts) reports invalid JSON as a REJECTED marker rather
  // than a match; substituteMarkers only ever touches matched markers, so a rejected one is left
  // exactly as authored — the render-time half of the "never fail the render" contract whose
  // write-time half is `theme.ts`'s lint-before-publish refusing to save markup like this at all.
  const theme = makeTheme(
    `<html><body><nav data-embed-config='{"type":"menu","id":"${HEADER_ID}"'>FALLBACK</nav></body></html>`
  );
  // Widened on purpose: a plain `= null` narrows `html` to `null`, since TS ignores the closure's assignment.
  let html = null as string | null;
  assert.doesNotThrow(() => {
    html = renderMarkup({ theme, pageId: "index", menus: { [HEADER_ID]: items({ label: "X", href: "/x" }) } });
  });
  assert.ok(html?.includes("FALLBACK"), "an unparseable marker is left exactly as authored, not blanked or crashed");
});

test("menu ids are discovered from pages and partials before supplying render data", () => {
  const theme = treeTheme();
  theme.partials.footer = `<nav data-embed-config='{"type":"menu","id":"footer-nav"}'></nav>`;
  theme.pages.other = `<nav data-embed-config='{"type":"menu","id":"${HEADER_ID}"}'></nav>`;
  assert.deepEqual(scanMenuEmbedIds(theme).slice().sort(), ["footer-nav", HEADER_ID].sort());
  const data: Record<string, StaticMenuItem[]> = {
    [HEADER_ID]: items({ label: "Docs", href: "/docs" }),
    "footer-nav": items({ label: "Footer", href: "/footer" }),
  };
  const menus = Object.fromEntries(scanMenuEmbedIds(theme).map((id) => [id, data[id]]));
  const html = renderMarkup({ theme, pageId: "index", menus });
  assert.ok(html?.includes('<a href="/docs">Docs</a>'));
});

test("partial preview wraps and renders the requested partial and returns null for a missing id", () => {
  const theme = treeTheme();
  theme.partials.preview = "<header>Preview content</header>";
  const html = renderStaticPartial({ theme, partialId: "preview" });
  assert.ok(html);
  const header = findElement(parse(html), "header");
  assert.ok(header);
  assert.deepEqual(header.childNodes.map((node) => "value" in node ? node.value : ""), ["Preview content"]);
  assert.equal(renderStaticPartial({ theme, partialId: "missing" }), null);
});

/** Same marker, opted into the dropdown variant (tree markup plus Jini's toggles and script). */
function dropdownTheme(markers = 1): DiscoveredTheme {
  const nav = `<nav data-embed-config='{"type":"menu","id":"${HEADER_ID}","variant":"dropdown"}'></nav>`;
  return makeTheme(`<html><body>${nav.repeat(markers)}</body></html>`);
}

function attr(el: DefaultTreeAdapterTypes.Element | undefined, name: string): string | undefined {
  return el?.attrs.find((a) => a.name === name)?.value;
}

function childElements(el: DefaultTreeAdapterTypes.Element, tag: string): DefaultTreeAdapterTypes.Element[] {
  return el.childNodes.filter((n): n is DefaultTreeAdapterTypes.Element => "tagName" in n && n.tagName === tag);
}

const DROPDOWN_MENU = items(
  { label: "Blog", href: "/blog", children: items({ label: "News", href: "/news" }) },
  { label: "Plan & Tell", href: "#", children: items({ label: "Podcast", href: "/podcast" }) },
  { label: "Contact", href: "/contact" },
);

test("the dropdown variant: root carries data-jini-dropdown; a linked parent gets a split toggle whose aria-controls is its child <ul>'s id", () => {
  const html = renderMarkup({ theme: dropdownTheme(), pageId: "index", menus: { [HEADER_ID]: DROPDOWN_MENU } });
  assert.ok(html);
  const root = findElement(findElement(parse(html), "nav")!, "ul")!;
  assert.equal(attr(root, "data-jini-dropdown"), "");
  assert.equal(attr(root, "class"), "menu-list depth-0");
  const [blog, plan, contact] = childElements(root, "li");
  assert.equal(attr(childElements(blog, "a")[0], "href"), "/blog");
  const toggle = childElements(blog, "button")[0];
  assert.equal(attr(toggle, "class"), "jini-menu-toggle");
  assert.equal(attr(toggle, "aria-expanded"), "false");
  assert.equal(attr(toggle, "aria-label"), "Blog submenu");
  assert.equal(attr(toggle, "aria-haspopup"), undefined);
  assert.equal(attr(toggle, "aria-controls"), attr(childElements(blog, "ul")[0], "id"));
  // A "#" parent: the toggle IS the label (keeps menu-item-label for the themes' drawer script).
  assert.equal(childElements(plan, "a").length, 0);
  const label = childElements(plan, "button")[0];
  assert.equal(attr(label, "class"), "menu-item-label jini-menu-toggle");
  assert.equal(attr(label, "aria-controls"), attr(childElements(plan, "ul")[0], "id"));
  assert.ok(html.includes(">Plan &amp; Tell</button>"));
  // Leaves render exactly as the tree variant.
  assert.equal(childElements(contact, "button").length, 0);
  assert.ok(html.includes('<li class="menu-item depth-0"><a href="/contact">Contact</a></li>'));
});

test("the dropdown variant: an unresolved parent renders as a label toggle", () => {
  const html = renderMarkup({
    theme: dropdownTheme(),
    pageId: "index",
    menus: { [HEADER_ID]: items({ label: "Gone", href: null, children: items({ label: "Kid", href: "/kid" }) }) },
  });
  assert.match(html ?? "", /<button type="button" class="menu-item-label jini-menu-toggle" aria-expanded="false" aria-controls="jini-submenu-\d+">Gone<\/button>/);
});

test("two dropdown markers on one page get unique submenu ids", () => {
  const html = renderMarkup({ theme: dropdownTheme(2), pageId: "index", menus: { [HEADER_ID]: DROPDOWN_MENU } }) ?? "";
  const ids = [...html.matchAll(/ id="(jini-submenu-\d+)"/g)].map((m) => m[1]);
  assert.equal(ids.length, 4);
  assert.equal(new Set(ids).size, 4);
});

test("the dropdown script is injected once with the dropdown variant and never with tree or flat", () => {
  const dropdown = renderMarkup({ theme: dropdownTheme(2), pageId: "index", menus: { [HEADER_ID]: DROPDOWN_MENU } }) ?? "";
  assert.equal(dropdown.split("<script data-jini-menu-dropdown-script>").length, 2);
  assert.ok(dropdown.indexOf("data-jini-menu-dropdown-script") < dropdown.indexOf("</body>"));
  for (const theme of [treeTheme(), flatTheme()]) {
    const html = renderMarkup({ theme, pageId: "index", menus: { [HEADER_ID]: DROPDOWN_MENU } }) ?? "";
    assert.ok(!html.includes("data-jini-menu-dropdown-script"));
    assert.ok(!html.includes("jini-menu-toggle"));
  }
});

// The other side of `withoutVisitorToolMarks`: stripping must never be what hides a missing or
// unescaped mark. Every control kind the renderer emits (flat link, tree link, inert label, dropdown
// toggle) carries its visitor handle, with the label escaped in the mark exactly as in the body.
test("every rendered menu control carries its visitor tool mark, label escaped", () => {
  const hostile = 'A"<b>';
  const escaped = "A&quot;&lt;b&gt;";
  const flat = renderStaticPage({ theme: flatTheme(), pageId: "index", menus: { [HEADER_ID]: items({ label: hostile, href: "/a" }) } }) ?? "";
  assert.match(flat, new RegExp(`<a href="/a" data-toolname="menu_[^"<>]+" data-tooldescription="${escaped}" data-tool-action="navigate">${escaped}</a>`));
  const tree = renderStaticPage({ theme: treeTheme(), pageId: "index", menus: { [HEADER_ID]: items(
    { label: hostile, href: "/a" }, { label: "Gone", available: false, children: items({ label: "Kid", href: "/kid" }) }) } }) ?? "";
  assert.match(tree, new RegExp(`<a href="/a" data-toolname="menu_[^"<>]+" data-tooldescription="${escaped}" data-tool-action="navigate">`));
  assert.match(tree, /<span class="menu-item-label" data-toolname="menu_[^"<>]+" data-tooldescription="Gone" data-tool-action="read">Gone<\/span>/);
  const dropdown = renderStaticPage({ theme: dropdownTheme(), pageId: "index", menus: { [HEADER_ID]: items(
    { label: "Gone", children: items({ label: "Kid", href: "/kid" }) }) } }) ?? "";
  assert.match(dropdown, /<button data-toolname="jini-submenu-\d+" data-tooldescription="Gone submenu" data-tool-action="menu" type="button"/);
});

test("flat menus omit both unavailable URLs and available items without a URL", () => {
  const html = injectMenuEmbeds({
    html: `<nav data-embed-config='{"type":"menu","id":"mixed"}'>Fallback</nav>`,
    menus: { mixed: items(
      { label: "Unpublished", href: "/unpublished", available: false },
      { label: "Unresolved", href: null, available: true },
      { label: "Live", href: "/live" },
    ) },
  });
  assert.equal(withoutVisitorToolMarks(html),
    `<nav data-embed-config='{"type":"menu","id":"mixed"}'><a href="/live">Live</a></nav>`);
});

test("dropdowns whose descendants all disappear render the parent link without an empty toggle", () => {
  const html = injectMenuEmbeds({
    html: `<nav data-embed-config='{"type":"menu","id":"mixed","variant":"dropdown"}'>Fallback</nav>`,
    menus: { mixed: items({ label: "Section", href: "/section", children: items(
      { label: "Unpublished", href: "/unpublished", available: false },
      { label: "Unresolved", href: null, available: true },
    ) }) },
  });
  assert.equal(withoutVisitorToolMarks(html),
    `<nav data-embed-config='{"type":"menu","id":"mixed","variant":"dropdown"}'><ul class="menu-list depth-0" data-jini-dropdown><li class="menu-item depth-0 has-children"><a href="/section">Section</a></li></ul></nav>`);
});

test("menu scanning ignores anonymous markers while retaining and deduplicating ids across partials", () => {
  const theme = makeTheme(`<nav data-embed-config='{"type":"menu"}'>Anonymous</nav>` +
    `<nav data-embed-config='{"type":"menu","id":"header"}'></nav>`);
  theme.partials.footer = `<nav data-embed-config='{"type":"menu","id":"footer"}'></nav>` +
    `<nav data-embed-config='{"type":"menu","id":"header"}'></nav>`;
  assert.deepEqual(scanMenuEmbedIds(theme).slice().sort(), ["footer", "header"]);
  const anonymous = `<nav data-embed-config='{"type":"menu"}'>Anonymous</nav>`;
  assert.equal(injectMenuEmbeds({ html: anonymous, menus: { header: items({ label: "Home", href: "/" }) } }), anonymous);
});
