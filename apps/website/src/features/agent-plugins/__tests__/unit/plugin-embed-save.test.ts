import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { restoredEntryRefs } from "@jini-ai/cms/pages/html-inverse";
import { warnUnindexedEntryRef } from "#src/contracts/core/entry-refs/unindexed-ref-warning";
/** OPUS-REVIEW T1: both seed and CAS writes validate before any mutation. */
import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { embedMarkerSnippetFromConfig } from "@jini-ai/cms/widgets/markers";
import { createPost } from "@jini-ai/cms/posts/post-create";
import { InMemoryPostRepo } from "#src/features/post/index";
import { InMemoryPagesHtmlDocumentStore } from "@jini-ai/cms/pages/html-document-store.memory";
import { InMemoryEntryRefsRepo } from "@jini-ai/cms/widgets";
import { createPageHtmlReverter } from "@jini-ai/cms/pages/html-reverter";
import { PAGES_EDIT_HTML_PERMISSION } from "#src/features/pages/permissions";
import { PluginEmbedValidationError } from "@jini-ai/agent-plugins/site/exports/diagnostics";
import { config, definition, harness, owner, workspaceId } from "../fixtures/plugin-exports.js";
const clock = { nowMs: () => Date.parse("2026-10-24T00:00:00.000Z") };

function restoreRefs(required: Omit<Parameters<typeof restoredEntryRefs>[0], "report">, _options = {}) {
  return restoredEntryRefs({ ...required, report: warnUnindexedEntryRef });
}

test("T1: invalid known props reject seed/save with a typed editor error and preserve content/version", async () => {
  const { runtime } = harness();
  const repo = new InMemoryPostRepo({});
  await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock }, input: { workspaceId, id: "page", title: "Page", kind: "page" } });
  const store = new InMemoryPagesHtmlDocumentStore({ scope: { workspaceId, postId: "page" }, deps: { repo, clock, validatePluginEmbeds: runtime.validateHtml, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: restoreRefs } });
  const invalid = embedMarkerSnippetFromConfig({ config: { ...config, props: { label: 42 } } });
  const beforeSeed = await repo.findById({ workspaceId, id: "page" });
  await assert.rejects(store.ensureHtmlFormat({ seedHtml: invalid }), PluginEmbedValidationError);
  assert.deepEqual(await repo.findById({ workspaceId, id: "page" }), beforeSeed);
  await store.ensureHtmlFormat({ seedHtml: "<p>Original</p>" });
  await store.read();
  const beforeWrite = await repo.findById({ workspaceId, id: "page" });
  await assert.rejects(store.write({ html: invalid }), PluginEmbedValidationError);
  assert.deepEqual(await repo.findById({ workspaceId, id: "page" }), beforeWrite);
  const valid = embedMarkerSnippetFromConfig({ config });
  await store.write({ html: valid });
  assert.equal(await store.read(), valid, "a refused edit does not poison the next valid plugin save");
  assert.notDeepEqual(await repo.findById({ workspaceId, id: "page" }), beforeWrite);
});

test("T1: unknown/disabled save with warnings; versions give actionable editor reasons", async () => {
  for (const packages of [[], [{ ...owner, enabled: false }]]) {
    const { runtime } = harness({ packages });
    const warnings = await runtime.validateHtml({ workspaceId, html: embedMarkerSnippetFromConfig({ config }) });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!.message, /fallback/);
  }
  const newer = await harness().runtime.validateHtml({ workspaceId, html: embedMarkerSnippetFromConfig({ config: { ...config, version: 4 } }) });
  assert.match(newer[0]!.message, /needs plugin v4/i);
  const retired = await harness({ packages: [{ ...owner, exports: { button: { ...definition, minVersion: 2 } } }] }).runtime.validateHtml({ workspaceId, html: embedMarkerSnippetFromConfig({ config }) });
  assert.match(retired[0]!.message, /contract v1 retired/i);
});

test("T8: a retired embed remains savable when its old props no longer match the current schema", async () => {
  const { runtime } = harness({ packages: [{ ...owner, exports: { button: {
    ...definition, minVersion: 2,
    props: { type: "object", properties: { caption: { type: "string" } }, required: ["caption"], additionalProperties: false },
  } } }] });
  // This v1 embed was valid with `label`; the current contract requires `caption` instead.
  const html = embedMarkerSnippetFromConfig({ config });
  await assert.doesNotReject(async () => {
    const warnings = await runtime.validateHtml({ workspaceId, html });
    assert.deepEqual(warnings.map(warning => warning.code), ["PLUGIN_VERSION_RETIRED"]);
  }, "retired contracts must produce a non-blocking version warning, not a props error");
});

test("T1: a mixed batch cannot hide invalid props behind an earlier valid occurrence", async () => {
  const { runtime } = harness();
  const html = embedMarkerSnippetFromConfig({ config }) + embedMarkerSnippetFromConfig({ config: { ...config, props: { label: true } } });
  await assert.rejects(runtime.validateHtml({ workspaceId, html }), PluginEmbedValidationError);
  await assert.rejects(runtime.validateHtml({ workspaceId: "other-site", html }), PluginEmbedValidationError);
});

test("T1: asynchronous validation cannot recapture a newer write's concurrency basis", async () => {
  const repo = new InMemoryPostRepo({});
  await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock }, input: { workspaceId, id: "page", title: "Page", kind: "page" } });
  let release!: () => void;
  const secondGate = new Promise<void>(resolve => { release = resolve; });
  const store = new InMemoryPagesHtmlDocumentStore({ scope: { workspaceId, postId: "page" }, deps: { repo, clock,
    validatePluginEmbeds: async ({ html }) => { if (html.includes("second")) await secondGate; return []; }, reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: restoreRefs } });
  await store.ensureHtmlFormat({ seedHtml: "<p>Original</p>" });
  await store.read();
  const first = store.write({ html: "<p>first</p>" });
  const second = store.write({ html: "<p>second</p>" });
  const rejected = assert.rejects(second, /edited elsewhere/);
  await first;
  release();
  await rejected;
  assert.equal(await store.read(), "<p>first</p>");
});

test("undoing a plugin-page edit restores the authored HTML and widget references", async () => {
  const { runtime } = harness();
  const repo = new InMemoryPostRepo({});
  const refs = new InMemoryEntryRefsRepo();
  await createPost({ deps: { reservedSegments: RESERVED_SEGMENTS, repo, clock },
    input: { workspaceId, id: "page-undo", title: "Page", kind: "page" } });
  const store = new InMemoryPagesHtmlDocumentStore({ scope: { workspaceId, postId: "page-undo" },
    deps: { repo, clock, entryRefsRepo: refs, validatePluginEmbeds: runtime.validateHtml,
      reportUnindexedRef: warnUnindexedEntryRef, restoredEntryRefs: restoreRefs } });
  const original = `<div data-embed-config='{"type":"widget","id":"restored-widget"}'></div>` + embedMarkerSnippetFromConfig({ config });
  await store.ensureHtmlFormat({ seedHtml: original });
  const source = { workspaceId, sourceEntryId: "page-undo" };
  const originalRefs = await refs.findBySource(source);
  assert.deepEqual(originalRefs, [{ ...source, sourceKind: "page-html-embed", targetKind: "entry",
    targetId: "restored-widget", fieldPath: "bodyHtml[embed:widget#1]" }]);

  await store.write({ html: "<p>Edited</p>" });
  assert.deepEqual(await refs.findBySource(source), []);
  const edited = await repo.findById({ workspaceId, id: "page-undo" });
  assert.ok(edited);
  const reverter = createPageHtmlReverter({ editPermission: PAGES_EDIT_HTML_PERMISSION, store: () => store, postRepo: repo });
  await reverter.applyInverse({ workspaceId, item: { id: "undo-item", changeSetId: "undo-set",
    entityType: "page-html", entityId: "page-undo", operation: "update", position: 0,
    entityVersionAtApply: edited.version, inversePayload: { format: "html", html: original } } }, { actorId: "editor" });

  assert.equal(await store.read(), original);
  assert.deepEqual(await refs.findBySource(source), originalRefs);
  const restored = await repo.findById({ workspaceId, id: "page-undo" });
  assert.ok(restored);
  assert.equal(restored.bodyHtml, original);
  assert.equal(restored.version, edited.version + 1);
});
