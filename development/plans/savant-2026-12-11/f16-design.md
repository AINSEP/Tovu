## 1. PLAN

```
Where: Tovu-side consent rules in features/consent (pure policy + HTML inventory), bound into the
assistant theme writer (features/theme/theme-write-tools.ts).
Why this layer: @jini-ai/cookie-consent owns the banner, receipts, auto-arm and the actual hold;
Tovu owns this product's tracker vocabulary, the write-time refusal and the words on cards. No Jini
edit, no theme JS edit, no second consent engine.
Data flow: authored HTML -> parse5 source offsets -> whole <script> elements -> known host or
conservative inline signature -> held by removing exactly that element (every other byte kept).
Raw external <script>/<iframe> -> refused at the assistant write before disk, naming the
declared-script path. The consent runtime then decides, per published revision, what may load.
Reused: parse5 (already a runtime dependency in several files), the existing theme write permission
and withSchemaOnRejection shape, the existing theme reload path, and the owner's card copy.

Delivered slice (first coherent, shippable part):
  apps/website/src/features/consent/known-trackers.ts          NEW  tracker hosts, shared-host exclusions, inline signatures, card copy
  apps/website/src/features/consent/theme-script-inventory.ts   NEW  byte-exact whole-script inventory and hold
  apps/website/src/features/consent/raw-embed-policy.ts          NEW  assistant-write refusal for raw external embeds
  apps/website/src/features/theme/theme-write-tools.ts           EDIT theme_write_file/theme_edit_file validate HTML content
  apps/website/src/features/consent/__tests__/known-trackers.test.ts        NEW
  apps/website/src/features/consent/__tests__/theme-script-inventory.test.ts NEW (all-denied hold case first)
  apps/website/src/features/consent/__tests__/raw-embed-policy.test.ts      NEW
  apps/website/src/features/theme/__tests__/theme-consent-write.test.ts     NEW (real write path: refused / allowed)

Risks:
- The tracker list is security data; a missed host means a tracker runs. Jini's list is the owner;
  this copy must be reconciled and tests pin the shared-host exclusions.
- Inline signatures are heuristics. Over-detection only produces a Keep card (never a block);
  under-detection is the real risk, which is why host matching is exact at any subdomain.
- Refusing raw external embeds at write changes an assistant workflow; the refusal names the
  declared-script/plugin-embed path instead of a generic error.
- Removing whole elements from a document is a byte-splice; tests assert every kept byte.

Must NOT change:
- Publish and export paths: never held or blocked (no edits to publish/export files).
- Theme JavaScript on disk: never rewritten or reordered.
- First-party theme scripts: never blocked.
- The admin Explore PUT route and existing authorization/mode gates.
- Reject/Accept parity CSS is Jini's existing lock; not touched here.

Remaining slices (files):
S1 all-denied RENDER test over bundled/imported/synthetic themes + "how many sites would arm":
  apps/website/src/features/consent/__tests__/all-denied-render.test.ts, fixture themes under
  apps/website/src/features/consent/__tests__/fixtures/ (needs the Jini consent runtime API, not supplied).
S2 Jini engine bindings (auto-arm default, host->category policy, cookie-list generator, reject parity):
  apps/website/src/server/runtime/composition/site-consent.ts,
  apps/website/src/server/inbound/public-http/middleware/site-cookie-consent.ts.
S3 Detection at theme import/update, plugin enable, publish/export findings; cards; decision record
  (ADR-066 migration): apps/website/src/features/consent/{detection.ts,decision-record.ts},
  apps/website/src/features/theme/{import-theme-file-tool.ts,publish-content.ts},
  apps/website/src/server/runtime/composition/{site-consent.ts,publish-content-manifest.ts}.
S4 Admin UI cards and the banner-off paused state: apps/admin/src/features/consent/*.
S5 Existing-site rollout and owner Keep decisions: apps/website/src/features/consent/rollout.ts.
S6 Generated cookie list on the privacy page: apps/website/src/features/consent/cookie-list.ts,
  apps/website/src/server/inbound/public-http/middleware/site-consent.ts.
```

## 2. FILES

### NEW `apps/website/src/features/consent/known-trackers.ts`

```ts
/**
 * @file The known-tracker vocabulary the 2026-12-09 consent protection checks.
 *
 * This is Tovu's copy for the decisions it makes itself (refusing a raw external embed at an
 * assistant write, naming what a card holds). The consent engine's own matching policy is
 * `@jini-ai/cookie-consent`'s; that package is the owner when the two lists disagree. A tracker is
 * held, never run, until the visitor agrees or the owner keeps it.
 */
export type TrackerCategory = "analytics" | "advertising" | "session-replay" | "chat" | "tag-manager";

export interface KnownTracker {
  /** A registrable host; any subdomain of it is the same vendor. */
  readonly host: string;
  readonly vendor: string;
  readonly category: TrackerCategory;
}

/** The owner's card when the banner is off but a known tracker is present: the tracker stays paused. */
export const TRACKING_PAUSED_CARD = "Tracking is paused until you choose Keep or turn the banner on.";

/**
 * Curated by vendor host. Deliberately short: a host is listed only when the vendor's own tracking
 * endpoint lives there, never because a site happens to load a shared asset CDN.
 */
export const KNOWN_TRACKERS: readonly KnownTracker[] = [
  { host: "googletagmanager.com", vendor: "Google Tag Manager", category: "tag-manager" },
  { host: "google-analytics.com", vendor: "Google Analytics", category: "analytics" },
  { host: "doubleclick.net", vendor: "Google Ads", category: "advertising" },
  { host: "connect.facebook.net", vendor: "Meta Pixel", category: "advertising" },
  { host: "analytics.tiktok.com", vendor: "TikTok Pixel", category: "advertising" },
  { host: "snap.licdn.com", vendor: "LinkedIn Insight", category: "advertising" },
  { host: "hotjar.com", vendor: "Hotjar", category: "session-replay" },
  { host: "clarity.ms", vendor: "Microsoft Clarity", category: "session-replay" },
  { host: "fullstory.com", vendor: "FullStory", category: "session-replay" },
  { host: "bat.bing.com", vendor: "Microsoft Advertising", category: "advertising" },
  { host: "intercom.io", vendor: "Intercom", category: "chat" },
  { host: "intercomcdn.com", vendor: "Intercom", category: "chat" },
  { host: "driftt.com", vendor: "Drift", category: "chat" },
  { host: "segment.com", vendor: "Segment", category: "analytics" },
  { host: "heap.io", vendor: "Heap", category: "analytics" },
  { host: "mixpanel.com", vendor: "Mixpanel", category: "analytics" },
  { host: "amplitude.com", vendor: "Amplitude", category: "analytics" },
];

/**
 * Hosts shared with ordinary content (a Pinterest image CDN, a Bing asset host): never classified,
 * even though a vendor name appears somewhere under the same parent domain.
 */
export const SHARED_TRACKER_HOSTS: ReadonlySet<string> = new Set(["s.pinimg.com", "c.bing.com"]);

/** Lower-case, one trailing root dot removed; never a URL or a port. O(h). */
function normalizedHost({ hostname }: { hostname: string }, _optional = {}): string {
  return hostname.trim().toLowerCase().replace(/\.$/, "");
}

/**
 * The known tracker at `hostname`, exact host or any subdomain of a listed one.
 * @returns the first matching vendor entry, or undefined for an unlisted or shared host.
 * @complexity O(t) tracker entries for t ≤ a few dozen.
 */
export function knownTrackerForHost({ hostname }: { hostname: string }, _optional: Record<string, never> = {}): KnownTracker | undefined {
  const host = normalizedHost({ hostname });
  if (SHARED_TRACKER_HOSTS.has(host)) return undefined;
  return KNOWN_TRACKERS.find((tracker) => host === tracker.host || host.endsWith(`.${tracker.host}`));
}

export interface InlineTrackerMatch { readonly vendor: string; readonly category: TrackerCategory }

/**
 * Conservative inline signatures, for a tag pasted without a host (inline GTM, `gtag(...)`,
 * `fbq(...)`, Hotjar/Clarity bootstraps, TikTok's `ttq`). Each is specific enough that a theme's
 * ordinary code does not match it; a match only ever produces a Keep card, never a block.
 */
const INLINE_TRACKER_SIGNATURES: readonly (InlineTrackerMatch & { readonly pattern: RegExp })[] = [
  { vendor: "Google Tag Manager", category: "tag-manager", pattern: /\bgtm\.js\b/ },
  { vendor: "Google Analytics (gtag)", category: "analytics", pattern: /\bgtag\s*\(/ },
  { vendor: "Meta Pixel", category: "advertising", pattern: /\bfbq\s*\(|\b_fbq\b/ },
  { vendor: "Hotjar", category: "session-replay", pattern: /\b_hjSettings\b|\bhj\s*\(/ },
  { vendor: "Microsoft Clarity", category: "session-replay", pattern: /\bclarity\s*\(|\bclarity\.ms\b/ },
  { vendor: "TikTok Pixel", category: "advertising", pattern: /\bttq\.(?:load|page|track)\b/ },
  { vendor: "FullStory", category: "session-replay", pattern: /\bFS\.(?:event|identify)\b|\bfullstory\b/ },
];

/**
 * The first inline signature in `text`.
 * @complexity O(s · n) for s signatures and n script characters.
 */
export function inlineTrackerFor({ text }: { text: string }, _optional: Record<string, never> = {}): InlineTrackerMatch | undefined {
  const match = INLINE_TRACKER_SIGNATURES.find((signature) => signature.pattern.test(text));
  return match ? { vendor: match.vendor, category: match.category } : undefined;
}
```

### NEW `apps/website/src/features/consent/theme-script-inventory.ts`

```ts
/**
 * @file Reads the `<script>` elements of authored HTML without changing one byte of them: the exact
 * source slice, its offsets, and whether it is a known tracker. The hold removes WHOLE elements by
 * those offsets, so a held tag never leaves half a script behind and the JavaScript inside is never
 * rewritten (owner decision 2026-12-09).
 */
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { inlineTrackerFor, knownTrackerForHost, type TrackerCategory } from "./known-trackers.js";

type Element = DefaultTreeAdapterMap["element"];
type ChildNode = DefaultTreeAdapterMap["childNode"];

export interface ScriptElement {
  readonly startOffset: number;
  readonly endOffset: number;
  /** Exactly `html.slice(startOffset, endOffset)`, the theme's own bytes. */
  readonly html: string;
  readonly src?: string;
  readonly tracker?: { readonly vendor: string; readonly category: TrackerCategory; readonly evidence: "host" | "inline" };
}

/** One attribute value, HTML attribute names being case-insensitive. O(a) attributes. */
function attributeOf({ element, name }: { element: Element; name: string }, _optional = {}): string | undefined {
  const lower = name.toLowerCase();
  return element.attrs.find((attribute) => attribute.name.toLowerCase() === lower)?.value;
}

/** The element's own text content (a script's raw body). O(n) child nodes. */
function textOf({ node }: { node: ChildNode }, _optional = {}): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  return "childNodes" in node ? node.childNodes.map((child) => textOf({ node: child })).join("") : "";
}

/** Every `tagName` element, document order, with source locations. O(html bytes). */
function elementsNamed({ html, tagName }: { html: string; tagName: string }, _optional = {}): Element[] {
  const found: Element[] = [];
  const visit = ({ nodes }: { nodes: readonly ChildNode[] }): void => {
    for (const node of nodes) {
      if (!("tagName" in node)) continue;
      if (node.tagName.toLowerCase() === tagName) found.push(node);
      if ("childNodes" in node) visit({ nodes: node.childNodes });
    }
  };
  visit({ nodes: parseFragment(html, { sourceCodeLocationInfo: true }).childNodes });
  return found;
}

/** The absolute http(s) host a `src` names, or undefined for a relative/data/javascript source. */
function sourceHost({ src }: { src: string | undefined }, _optional = {}): string | undefined {
  if (src === undefined) return undefined;
  const raw = src.trim();
  if (!/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(raw)) return undefined;
  try {
    const url = new URL(raw, "https://relative.invalid");
    return url.protocol === "http:" || url.protocol === "https:" ? url.hostname : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Every `<script>` with its exact bytes and, when recognized, its tracker.
 * An inline tag is classified only when it names no source at all.
 * @complexity O(html bytes + script text).
 */
export function inventoryScripts({ html }: { html: string }, _optional: Record<string, never> = {}): ScriptElement[] {
  return elementsNamed({ html, tagName: "script" }).flatMap((element) => {
    const location = element.sourceCodeLocation;
    if (!location?.startTag) return [];
    const startOffset = location.startTag.startOffset;
    const endOffset = location.endTag?.endOffset ?? location.startTag.endOffset;
    const src = attributeOf({ element, name: "src" });
    const host = sourceHost({ src });
    const hostTracker = host === undefined ? undefined : knownTrackerForHost({ hostname: host });
    const inline = src === undefined && hostTracker === undefined ? inlineTrackerFor({ text: textOf({ node: element }) }) : undefined;
    const tracker = hostTracker
      ? { vendor: hostTracker.vendor, category: hostTracker.category, evidence: "host" as const }
      : inline
        ? { vendor: inline.vendor, category: inline.category, evidence: "inline" as const }
        : undefined;
    return [{ startOffset, endOffset, html: html.slice(startOffset, endOffset), ...(src === undefined ? {} : { src }), ...(tracker ? { tracker } : {}) }];
  });
}

/**
 * `html` without the whole tracker elements `isHeld` selects, every other byte unchanged.
 * Default `isHeld` holds every known tracker: an unspecified decision is never "run".
 * @complexity O(html bytes + held elements).
 */
export function withoutHeldTrackerScripts(
  { html, isHeld = () => true }: { html: string; isHeld?: (entry: ScriptElement) => boolean },
  _optional: Record<string, never> = {},
): { html: string; held: ScriptElement[] } {
  const held = inventoryScripts({ html }).filter((entry) => entry.tracker !== undefined && isHeld(entry));
  let remaining = html;
  // Back to front, so each splice keeps the offsets of the elements still to remove.
  for (const entry of [...held].sort((left, right) => right.startOffset - left.startOffset)) {
    remaining = remaining.slice(0, entry.startOffset) + remaining.slice(entry.endOffset);
  }
  return { html: remaining, held };
}
```

### NEW `apps/website/src/features/consent/raw-embed-policy.ts`

```ts
/**
 * @file The assistant-write rule for raw third-party embeds (owner decision 2026-12-09): a pasted
 * external `<script>` or `<iframe>` is refused at validation and the message names the
 * declared-script path instead. Admin and public rendering are untouched; publish and export are
 * never blocked by this.
 */
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";

type ChildNode = DefaultTreeAdapterMap["childNode"];
type EmbedTag = "script" | "iframe";

/** Files that carry browser-executable authored markup; a `.js` or `.css` write is not scanned. */
export const HTML_AUTHORING_EXTENSIONS: ReadonlySet<string> = new Set([".html", ".htm", ".liquid", ".hbs", ".handlebars"]);

/** Whether a theme-relative path is authored HTML (the only content this rule judges). O(1). */
export function isHtmlAuthoringPath({ relativePath }: { relativePath: string }, _optional = {}): boolean {
  const dot = relativePath.lastIndexOf(".");
  return dot >= 0 && HTML_AUTHORING_EXTENSIONS.has(relativePath.slice(dot).toLowerCase());
}

export class RawExternalEmbedRefusedError extends Error {
  constructor({ toolId, tag, target }: { toolId: string; tag: EmbedTag; target: string }) {
    super(
      `${toolId}: a raw external <${tag}> (${target}) is not allowed in authored HTML. ` +
        `Declare it as a consent-gated theme script ({src, consent:["analytics"]}) in theme.json, ` +
        `or use the provider's plugin embed (the YouTube block for video) instead. Nothing was written.`,
    );
    this.name = "RawExternalEmbedRefusedError";
  }
}

/** The absolute http(s) target a `src` names, or undefined (relative, data:, javascript:, blank). */
function externalTarget({ value }: { value: string }, _optional = {}): string | undefined {
  const raw = value.trim();
  if (raw === "" || !/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(raw)) return undefined;
  try {
    const url = new URL(raw, "https://relative.invalid");
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Every external script/iframe source in document order. O(html bytes). */
export function rawExternalEmbeds({ html }: { html: string }, _optional: Record<string, never> = {}): { tag: EmbedTag; target: string }[] {
  const found: { tag: EmbedTag; target: string }[] = [];
  const visit = ({ nodes }: { nodes: readonly ChildNode[] }): void => {
    for (const node of nodes) {
      if (!("tagName" in node)) continue;
      const tag = node.tagName.toLowerCase();
      if (tag === "script" || tag === "iframe") {
        const target = externalTarget({ value: node.attrs.find((attribute) => attribute.name.toLowerCase() === "src")?.value ?? "" });
        if (target !== undefined) found.push({ tag, target });
      }
      if ("childNodes" in node) visit({ nodes: node.childNodes });
    }
  };
  visit({ nodes: parseFragment(html).childNodes });
  return found;
}

/**
 * @throws {RawExternalEmbedRefusedError} for the first raw external embed; nothing else is read.
 * @complexity O(html bytes).
 */
export function assertNoRawExternalEmbeds({ html, toolId }: { html: string; toolId: string }, _optional: Record<string, never> = {}): void {
  const [first] = rawExternalEmbeds({ html });
  if (first) throw new RawExternalEmbedRefusedError({ toolId, ...first });
}
```

### EDIT `apps/website/src/features/theme/theme-write-tools.ts`

```diff
--- a/apps/website/src/features/theme/theme-write-tools.ts
+++ b/apps/website/src/features/theme/theme-write-tools.ts
@@ -9,6 +9,7 @@
 import { CATALOG_BY_ID } from "./theme-tool-catalog.js";
 import { assertCompiledWriteBoundaryUnchanged, applyThemeFileEdit } from "./theme-tool-editing.js";
 import { toThemeToolView } from "./theme-tool-view.js";
+import { assertNoRawExternalEmbeds, isHtmlAuthoringPath } from "../consent/raw-embed-policy.js";
 
 
     export async function theme_write_file(routeDeps: ThemeToolDeps, ctx: Parameters<ToolHandler>[0]) {
@@ -27,6 +28,10 @@
         // `assertThemeFileWritable`'s own doc; shared with `theme_edit_file` below.
         assertThemeFileWritable({ theme, relativePath });
 
+        // Owner decision 2026-12-09: a tracker pasted into theme HTML is held by consent, never
+        // silently run, and a raw external embed is refused with the declared-script path.
+        if (isHtmlAuthoringPath({ relativePath })) assertNoRawExternalEmbeds({ html: content, toolId: "theme_write_file" });
         assertCompiledWriteBoundaryUnchanged({ theme, relativePath, content });
         let previousRevision: { trashedPath: string; note: string } | undefined;
         ctx.signal.throwIfAborted();
@@ -143,6 +148,8 @@
         const currentContent = readThemeFile({ themeDir: theme.dir, themesRoot: routeDeps.themesDir, relativePath });
         const { nextContent, occurrencesReplaced } = applyThemeFileEdit({ currentContent, edit: { oldString, newString, replaceAll, ...(input.intent === "delete" ? { intent: "delete" as const } : {}) }, relativePath });
 
+        // Check the edited result, not just the input: an edit can introduce the embed.
+        if (isHtmlAuthoringPath({ relativePath })) assertNoRawExternalEmbeds({ html: nextContent, toolId: "theme_edit_file" });
         assertCompiledWriteBoundaryUnchanged({ theme, relativePath, content: nextContent });
         ctx.signal.throwIfAborted();
         writeThemeFile({ themeDir: theme.dir, themesRoot: routeDeps.themesDir, relativePath, content: nextContent });
```

### NEW `apps/website/src/features/consent/__tests__/known-trackers.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { TRACKING_PAUSED_CARD, knownTrackerForHost } from "../known-trackers.js";

describe("knownTrackerForHost", () => {
  it("matches a vendor host and its subdomains, case- and trailing-dot-insensitively", () => {
    expect(knownTrackerForHost({ hostname: "WWW.Googletagmanager.com." })?.vendor).toBe("Google Tag Manager");
    expect(knownTrackerForHost({ hostname: "region1.google-analytics.com" })?.category).toBe("analytics");
  });

  it("never classifies a host shared with ordinary content", () => {
    expect(knownTrackerForHost({ hostname: "s.pinimg.com" })).toBeUndefined();
    expect(knownTrackerForHost({ hostname: "c.bing.com" })).toBeUndefined();
  });

  it("does not match a host that merely contains a vendor name", () => {
    expect(knownTrackerForHost({ hostname: "notgoogletagmanager.com" })).toBeUndefined();
    expect(knownTrackerForHost({ hostname: "example.com" })).toBeUndefined();
  });

  it("states the owner's paused-tracking card verbatim", () => {
    expect(TRACKING_PAUSED_CARD).toBe("Tracking is paused until you choose Keep or turn the banner on.");
  });
});
```

### NEW `apps/website/src/features/consent/__tests__/theme-script-inventory.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { inventoryScripts, withoutHeldTrackerScripts } from "../theme-script-inventory.js";

const PAGE =
  '<p>before</p>' +
  '<script src="https://www.googletagmanager.com/gtm.js?id=GTM-1"></script>' +
  '<script>console.log("theme")</script>' +
  '<script>gtag("config", "G-1")</script>' +
  '<p>after</p>';

describe("consent script hold", () => {
  it("all categories denied: every known tracker is held, byte-for-byte, and nothing else is", () => {
    const { html, held } = withoutHeldTrackerScripts({ html: PAGE });
    expect(held.map((entry) => entry.tracker?.vendor)).toEqual(["Google Tag Manager", "Google Analytics (gtag)"]);
    expect(html).toBe('<p>before</p><script>console.log("theme")</script><p>after</p>');
    for (const entry of held) expect(PAGE.slice(entry.startOffset, entry.endOffset)).toBe(entry.html);
  });

  it("an allowed category can release its own element without touching the others", () => {
    const { html, held } = withoutHeldTrackerScripts({
      html: PAGE,
      isHeld: (entry) => entry.tracker?.category !== "tag-manager",
    });
    expect(held.map((entry) => entry.tracker?.vendor)).toEqual(["Google Tag Manager"]);
    expect(html).toContain('gtag("config", "G-1")');
  });

  it("classifies a host by any subdomain and leaves relative sources unclassified", () => {
    const html = '<script src="//cdn.hotjar.com/x.js"></script><script src="/theme-assets/studio/js/main.js"></script>';
    const entries = inventoryScripts({ html });
    expect(entries[0]?.tracker).toEqual({ vendor: "Hotjar", category: "session-replay", evidence: "host" });
    expect(entries[1]?.tracker).toBeUndefined();
  });
});
```

### NEW `apps/website/src/features/consent/__tests__/raw-embed-policy.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { assertNoRawExternalEmbeds, isHtmlAuthoringPath } from "../raw-embed-policy.js";

describe("assistant-write raw embed policy", () => {
  it("refuses an external script and names the declared-script path", () => {
    expect(() => assertNoRawExternalEmbeds({ html: '<script src="https://cdn.example.com/a.js"></script>', toolId: "theme_write_file" }))
      .toThrow(/consent-gated theme script/);
  });

  it("refuses an external iframe, including protocol-relative sources", () => {
    expect(() => assertNoRawExternalEmbeds({ html: '<iframe src="//player.example.com/x"></iframe>', toolId: "theme_write_file" }))
      .toThrow(/<iframe>/);
  });

  it("allows the site's own assets, inline scripts and data: sources", () => {
    for (const html of [
      '<script src="/theme-assets/studio/js/main.js"></script>',
      '<script>console.log("theme")</script>',
      '<script src="data:text/javascript,console.log(1)"></script>',
      '<iframe src="/preview"></iframe>',
    ]) expect(() => assertNoRawExternalEmbeds({ html, toolId: "theme_write_file" })).not.toThrow();
  });

  it("scopes the rule to authored HTML paths", () => {
    expect(isHtmlAuthPath("render/pages/index.html")).toBe(true);
    expect(isHtmlAuthPath("render/pages/index.liquid")).toBe(true);
    expect(isHtmlAuthPath("scripts/main.js")).toBe(false);
    expect(isHtmlAuthPath("theme.json")).toBe(false);
  });
});

function isHtmlAuthPath(path: string): boolean {
  return isHtmlAuthoringPath({ relativePath: path });
}
```

### NEW `apps/website/src/features/theme/__tests__/theme-consent-write.test.ts`

```ts
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { theme_write_file } from "../theme-write-tools.js";
import { discoverAllBuiltInThemes } from "../theme-discovery.js";
import type { ThemeToolDeps } from "../asset-operations.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** One valid static theme with an editable page, and only the deps the write path reads. */
function studioTheme() {
  const root = mkdtempSync(join(tmpdir(), "tovu-consent-theme-"));
  dirs.push(root);
  const themeDir = join(root, "static", "studio");
  mkdirSync(join(themeDir, "render", "pages"), { recursive: true });
  writeFileSync(join(themeDir, "theme.json"), JSON.stringify({ id: "studio", name: "Studio", version: "1.0.0", tier: "static" }));
  writeFileSync(join(themeDir, "tokens.json"), "{}");
  writeFileSync(join(themeDir, "render", "pages", "index.html"), "<html><body></body></html>");
  const themes = discoverAllBuiltInThemes({ dir: root, source: "site" });
  const deps = { workspaceId: "workspace-local", themes, themesDir: root,
    authorize: async () => ({ allowed: true, reason: "test" }),
  } as unknown as ThemeToolDeps;
  return { deps, pagePath: join(themeDir, "render", "pages", "index.html") };
}

function context(input: Record<string, unknown>) {
  return { principal: { id: "owner-1" }, run: { id: "run-1" }, input, signal: new AbortController().signal } as unknown as Parameters<typeof theme_write_file>[1];
}

describe("theme_write_file consent policy", () => {
  it("refuses a raw external tracker script before writing anything", async () => {
    const { deps, pagePath } = studioTheme();
    await expect(theme_write_file(deps, context({ themeId: "studio", path: "render/pages/index.html",
      content: '<script src="https://www.googletagmanager.com/gtm.js"></script>' })))
      .rejects.toThrow(/consent-gated theme script/);
    expect(readFileSync(pagePath, "utf8")).toBe("<html><body></body></html>");
  });

  it("still writes an ordinary inline script", async () => {
    const { deps } = studioTheme();
    const result = await theme_write_file(deps, context({ themeId: "studio", path: "render/pages/index.html",
      content: '<script>console.log("ok")</script>' }));
    expect(result).toMatchObject({ themeId: "studio", path: "render/pages/index.html" });
  });
});
```

## 3. OPEN QUESTIONS

- **T1..T9 are not enumerated in the supplied plan text.** It states rules and owner decisions, not the numbered jobs, so the slice mapping above (S1–S6) is my reconstruction. Confirm against the full plan before merging.
- **"The all-denied render test comes first" is not delivered as a render test.** The Jini consent runtime's all-denied API and the theme render harness are not in the supplied files; I did not invent either. The delivered inventory test starts with the all-denied hold at the byte level; the real render test is S1.
- **The consent engine API is not supplied.** I assumed `@jini-ai/cookie-consent` keeps owning auto-arm, the hold and the cookie list (as the README and `site-consent.ts` ports show), and wrote only Tovu-side pure policy that it can consume. If the engine exports a different tracker/hold contract, these modules should bind to it instead of keeping their own list.
- **The tracker list is security data.** The host list here is Tovu's copy for write-time decisions; the Jini list remains the owner. I included only hosts named in the plan text plus a small set of unambiguous vendor endpoints, with shared hosts excluded. It needs reconciliation with the Jini list and an owner review.
- **Inline signatures are heuristics.** They can over-match a theme's own analytics snippet; that only produces a Keep card, never a block. Under-matching is the real risk, which is why host matching is the primary signal.
- **Scope of the write refusal.** I applied it to the assistant's `theme_write_file`/`theme_edit_file` (authored HTML extensions only), per "Assistant write tools reject…". The admin Explore PUT route keeps its existing gates. If the owner wants the same refusal there, the check belongs in `isPutWritable`, not in the shared writer, so the refusal copy stays tool-specific.
- **The banner-off paused card** is exported as the exact sentence but not mounted: its admin UI and the revision-backed Keep decision are S4/S5, and no supplied admin file owns the consent screen yet.
- **No new npm dependencies.** parse5 is already a runtime dependency (used by `visitor-publication.ts` and the theme preview code).
- **No Jini edits and no theme JS edits**, per the feature rules; the diff only changes Tovu's theme write path.