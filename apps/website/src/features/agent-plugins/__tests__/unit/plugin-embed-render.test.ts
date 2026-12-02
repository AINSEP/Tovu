/** OPUS-REVIEW T1: actual host admission -> CMS HTML port -> Tovu structured substitution. */
import assert from "node:assert/strict";
import test from "node:test";
import { resolveHtmlPageEmbeds } from "@jini-ai/cms/widgets/html";
import { embedMarkerSnippetFromConfig, markersOfType } from "@jini-ai/cms/widgets/markers";
import { InMemoryEntryRepo } from "@jini-ai/cms/entries";
import { InMemoryVersionedMediaRepo } from "@jini-ai/cms/media";
import { InMemoryMediaContentTypeStore } from "@jini-ai/cms/media/site/content-type-store";
import { InMemoryTransformDefinitionRepo } from "#src/features/media/index";
import { InMemoryPostRepo } from "#src/features/post/index";
import { buildWidgetHostPorts, READ_ONLY_WIDGET_POST_WRITES } from "#src/features/widgets/deps";
import { renderHtmlPageBody } from "#src/server/inbound/public-http/http/site/render/page-body";
import { config, definition, harness, owner, workspaceId } from "../fixtures/plugin-exports.js";

async function render(html: string, runtime = harness().runtime) {
  const port = runtime.forRender({ mode: "live" });
  const resolved = await resolveHtmlPageEmbeds({ deps: { host: buildWidgetHostPorts({ postWrites: READ_ONLY_WIDGET_POST_WRITES, postRepo: new InMemoryPostRepo({}) }, {}), entryRepo: new InMemoryEntryRepo(), pluginExports: port }, input: { workspaceId, html } });
  return { html: renderHtmlPageBody({ html, resolved }), head: port.headHtml({}) };
}
function marker(overrides: Record<string, unknown> = {}) {
  return embedMarkerSnippetFromConfig({ config: { ...config, ...overrides } }).replace('></div>', '><p>Authored fallback</p></div>');
}

test("T1: two occurrences preserve classes/attributes and canonical host stamps, escaping props once", async () => {
  const first = marker({ props: { label: "O'Brien </div> {{host.secret}}" }, future: "ignored" })
    .replace("<div ", '<div id="author" class="site-button" style="--plugin-signin-bg: pink" aria-label="login" data-plugin="forged" data-component="forged" data-embed-v="99" data-consent-category="marketing" ');
  const result = await render(first + marker({ props: { label: "Second" } }));
  assert.match(result.html, /id="author"/);
  assert.match(result.html, /class="site-button"/);
  assert.match(result.html, /style="--plugin-signin-bg: pink"/);
  assert.match(result.html, /aria-label="login"/);
  assert.match(result.html, /data-plugin="tovu\/demo"/);
  assert.match(result.html, /data-component="button"/);
  assert.match(result.html, /data-embed-v="1"/);
  // Validated fragments cannot contain scripts/iframes; the host strips authored consent stamps.
  assert.doesNotMatch(result.html, /data-consent-category/);
  assert.doesNotMatch(result.html, /forged|data-embed-config|Authored fallback/);
  assert.match(result.html, /O'Brien &lt;\/div&gt; {{host.secret}}/);
  assert.match(result.html, />Second<\/span>/);
  assert.equal((result.head.match(/rel="stylesheet"/g) ?? []).length, 1);
  assert.deepEqual(markersOfType({ html: first, type: "plugin" })[0]?.config.props, { label: "O'Brien </div> {{host.secret}}" });
});

test("T1: declared plugin/component renames and default version work; undeclared names fall back", async () => {
  assert.match((await render(marker({ plugin: "tovu/old-demo", component: "old-button", version: undefined }))).html, /data-plugin="tovu\/demo"/);
  for (const override of [{ plugin: "tovu/guessed" }, { component: "guessed" }, { version: 4 }, { version: 0 }, { version: null }, { props: null }, { props: { label: false } }]) {
    const result = await render(marker(override));
    assert.match(result.html, /<p>Authored fallback<\/p>/);
    assert.doesNotMatch(result.html, /data-embed-config|plugin-demo-button/);
  }
});

test("T1: disabled, unavailable, retired and ambiguous contracts retain authored wrapper and fallback", async () => {
  const variants = [harness({ packages: [{ ...owner, enabled: false }] }), harness({ ready: false }),
    harness({ packages: [{ ...owner, exports: { button: { ...definition, minVersion: 2 } } }] }),
    harness({ packages: [owner, { ...owner, id: "tovu/other", renamedFrom: ["tovu/old-demo"] }] })];
  for (const variant of variants) {
    const result = await render(marker({ plugin: "tovu/old-demo" }).replace("<div ", '<div class="fallback-wrapper" '), variant.runtime);
    assert.match(result.html, /class="fallback-wrapper"/);
    assert.match(result.html, /<p>Authored fallback<\/p>/);
    assert.doesNotMatch(result.html, /data-embed-config|plugin-demo-button/);
  }
});

test("T1: disabled exports retain fallback without reading their template bytes", async () => {
  const fixture = harness({ packages: [{ ...owner, enabled: false }] });
  assert.equal(fixture.reads(), 0);
  const result = await render(marker(), fixture.runtime);
  assert.match(result.html, /<p>Authored fallback<\/p>/);
  assert.doesNotMatch(result.html, /plugin-demo-button|data-embed-config/);
  assert.equal(fixture.reads(), 0);
});

test("T1: host refusal, static template hrefs and template scripts cannot break a page", async () => {
  for (const html of ['<a href="/static">bad</a>', '<script>alert(1)</script>']) {
    const result = await render(marker(), harness({ template: html }).runtime);
    assert.match(result.html, /Authored fallback/);
    assert.doesNotMatch(result.html, /data-embed-config|<script/);
  }
});

test("T1: legacy widget/media/content HTML is byte-identical with the optional plugin port", async () => {
  const html = '<div data-embed-config=\'{"type":"widget","id":"missing"}\'></div><div data-embed-config=\'{"type":"media","slug":"promo-cc"}\'></div><div data-embed-config=\'{"type":"content","id":"missing"}\'></div>';
  const sha256 = "a".repeat(64);
  const mediaRepo = new InMemoryVersionedMediaRepo({}, { initialRows: [{
    id: "video-cc", workspaceId, slug: "promo-cc", title: "Promo", alt: "", caption: "", credit: "",
    source: { sha256 }, status: "active", createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z", version: 1, width: null, height: null, cssClass: null, htmlAttributes: null,
  }] });
  const mediaContentTypeStore = new InMemoryMediaContentTypeStore();
  await mediaContentTypeStore.set({ workspaceId, sha256, contentType: "video/mp4" });
  const deps = { host: buildWidgetHostPorts({ postWrites: READ_ONLY_WIDGET_POST_WRITES, postRepo: new InMemoryPostRepo({}) }, {}), entryRepo: new InMemoryEntryRepo(),
    mediaRepo, mediaContentTypeStore, transformRepo: new InMemoryTransformDefinitionRepo({}) };
  const input = { workspaceId, html };
  const baseline = renderHtmlPageBody({ html, resolved: await resolveHtmlPageEmbeds({ deps, input }) });
  assert.match(baseline, /<video\b[^>]*\bsrc="\/m\/promo-cc\/original\.mp4/);
  const pluginExports = harness().runtime.forRender({ mode: "live" });
  const withPlugin = await resolveHtmlPageEmbeds({ deps: { ...deps, pluginExports }, input });
  assert.equal(renderHtmlPageBody({ html, resolved: withPlugin }), baseline);
});

test("T1: host links require the same plugin's ready provider and workspace", async () => {
  const { createPluginExportRuntime } = await import("../../exports/runtime.js");
  const { source } = harness();
  const runtime = createPluginExportRuntime({ workspaceId, source,
    listProviders: async () => [{ id: "demo", pluginId: "other-plugin" } as import("@jini-ai/user-management/server").LoginProvider] });
  assert.match((await render(marker(), runtime)).html, /Authored fallback/);
  assert.equal(await runtime.forRender({ mode: "live" }).resolve({ workspaceId: "other-workspace", config }), undefined);
});

test("T1: export discovery projects contracts and ready snippets without host paths", async () => {
  const packages = [{ ...owner, exports: { button: { ...definition, props: { type: "object" as const, properties: {}, additionalProperties: false as const } } } }];
  const { runtime } = harness({ packages });
  const rows = await runtime.catalog({ workspaceId });
  const row = rows.get("demo")![0]!;
  assert.equal(row.availability, "ready");
  assert.equal(row.consent, "functional");
  assert.equal(row.version, 3);
  assert.deepEqual(markersOfType({ html: row.snippet!, type: "plugin" })[0]?.config,
    { type: "plugin", plugin: "tovu/demo", component: "button", version: 3, props: {} });
  assert.doesNotMatch(JSON.stringify([...rows]), /not-exposed|packageRoot|button.html/);
});

test("T1: script-free plugin content remains visible without an obsolete consent stamp", async () => {
  const rendered = await render(marker());
  assert.match(rendered.html, /data-plugin="tovu\/demo"/);
  assert.doesNotMatch(rendered.html, /data-consent-category/);
  assert.match(rendered.html, /<span>Continue<\/span>/);
  assert.doesNotMatch(rendered.html, /<template data-jini-consent-resource/);
});
