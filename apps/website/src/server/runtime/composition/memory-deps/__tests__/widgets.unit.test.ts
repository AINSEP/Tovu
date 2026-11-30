import assert from "node:assert/strict";
import test from "node:test";
import type { wireCoreResolvers } from "@jini-ai/cms/widgets/resolvers";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import { InMemoryMediaContentTypeStore } from "@jini-ai/cms/media/site/content-type-store";
import { InMemoryTransformDefinitionRepo } from "#src/features/media/index";
import { InMemoryPostRepo } from "#src/features/post/index";
import { InMemorySettingsRepo } from "#src/features/settings/index";
import { seededPosts, seededWorkspace } from "../../../configuration/seed.js";
import { composeMemoryRepos } from "../slices/repos.js";
import { createMemoryWidgets, type MemoryWidgetsRequired } from "../widgets.js";

type ResolverInputs = Parameters<typeof wireCoreResolvers>[0];
const AT = "2026-11-30T12:00:00.000Z";

function widgetContext(_required = {}, _optional = {}) {
  const mediaAccessEvidence = createMediaAccessEvidence();
  const repos = composeMemoryRepos({ mediaAccessEvidence });
  const postRepo = new InMemoryPostRepo({}, { initialRows: seededPosts, mediaAccessEvidence });
  return { ...repos, postRepo, settingsRepo: new InMemorySettingsRepo() };
}

/** Capture registration, then drive the real bound readers/resolvers against real stores. */
function recordedWidgets({ deferred }: Partial<Pick<MemoryWidgetsRequired, "deferred">> = {}, _optional = {}) {
  const context = widgetContext();
  const seen: { inputs?: ResolverInputs } = {};
  const unused = () => { throw new Error("A gallery dependency was read before rendering"); };
  const widgets = createMemoryWidgets({ context, deferred: deferred ?? {
    transformDefinitionRepo: unused, mediaContentTypeStore: unused,
  } }, { wireResolvers: required => { seen.inputs = required; } });
  assert.ok(seen.inputs, "composition must register widget resolvers");
  return { context, widgets, inputs: seen.inputs };
}

test("memory widgets share root stores and timezone without eagerly reading gallery ports", () => {
  const { context, widgets, inputs } = recordedWidgets();
  assert.equal(inputs.entryList, context.entryRepo);
  assert.equal(inputs.contentTypes, widgets.contentTypeRepo);
  assert.equal(inputs.siteTimeZone, widgets.siteTimeZone);
  assert.equal(inputs.crypto, globalThis.crypto);
  const other = recordedWidgets().widgets;
  for (const key of ["menuRepo", "navLocationBindingRepo", "formDefinitionRepo", "contentTypeRepo", "entryRefsRepo", "widgetBindingRepo"] as const) {
    assert.notEqual(widgets[key], other[key], `${key} belongs to one memory root`);
  }
});

test("memory widgets bind form readers to the same repository the root exposes", async () => {
  const { widgets, inputs } = recordedWidgets();
  const form = { id: "memory-contact", workspaceId: seededWorkspace.id, name: "Contact", slug: "memory-contact",
    fields: [], notify: { enabled: false, recipients: [] }, status: "active" as const, version: 1, createdAt: AT, updatedAt: AT };
  await widgets.formDefinitionRepo.create(form);
  assert.deepEqual(await inputs.formDefinitionRepo.findById({ workspaceId: form.workspaceId, id: form.id }), form);
  assert.deepEqual(await inputs.formDefinitionRepo.findBySlug({ workspaceId: form.workspaceId, slug: form.slug }), form);
  assert.equal(await inputs.formDefinitionRepo.findById({ workspaceId: "another-workspace", id: form.id }), null);
});

test("memory widget menu targets follow post renames in the root repository", async () => {
  const { context, inputs } = recordedWidgets();
  assert.ok(inputs.resolveMenuTargetHref);
  const post = seededPosts.find(row => row.slug === "about")!;
  const query = { target: { kind: "entryRef" as const, entryId: post.id }, context: { workspaceId: post.workspaceId } };
  assert.deepEqual(await inputs.resolveMenuTargetHref(query), { path: "/about", available: true });
  await context.postRepo.save({ ...post, slug: "renamed-about", version: post.version + 1 });
  assert.deepEqual(await inputs.resolveMenuTargetHref(query), { path: "/renamed-about", available: true });
  await context.postRepo.save({ ...post, status: "draft", version: post.version + 2 });
  assert.deepEqual(await inputs.resolveMenuTargetHref(query), { path: "", available: false });
});

test("memory widget galleries read current MIME and transform ports at each render", async () => {
  let contentTypes = new InMemoryMediaContentTypeStore();
  const transformRepo = new InMemoryTransformDefinitionRepo({}, { initialRows: [] });
  const reads: string[] = [];
  const { context, inputs } = recordedWidgets({ deferred: {
    transformDefinitionRepo: () => { reads.push("transforms"); return transformRepo; },
    mediaContentTypeStore: () => { reads.push("types"); return contentTypes; },
  } });
  assert.deepEqual(reads, []);
  assert.ok(inputs.galleryMedia);
  const workspaceId = seededWorkspace.id;
  await context.mediaRepo.save({ id: "gallery-asset", workspaceId, title: "Gallery asset", slug: "gallery-asset",
    alt: "Gallery image", caption: "", credit: "", source: { sha256: "gallery-sha" }, status: "active",
    createdAt: AT, updatedAt: AT, version: 1, width: 640, height: 360, cssClass: null, htmlAttributes: null });
  const query = { refs: [{ type: "media" as const, id: null, slug: "gallery-asset", name: null, variant: null, header: false }],
    context: { workspaceId, preview: false } };
  await contentTypes.set({ workspaceId, sha256: "gallery-sha", contentType: "audio/mpeg" });
  const first = await inputs.galleryMedia(query);
  assert.equal(first.get("gallery-asset")?.props.contentType, "audio/mpeg");
  contentTypes = new InMemoryMediaContentTypeStore();
  await contentTypes.set({ workspaceId, sha256: "gallery-sha", contentType: "video/mp4" });
  const second = await inputs.galleryMedia(query);
  assert.equal(second.get("gallery-asset")?.props.contentType, "video/mp4", "a captured boot-time store would still return audio/mpeg");
  assert.deepEqual(reads, ["transforms", "types", "transforms", "types"]);
});

test("memory widget galleries propagate deferred-port failures unchanged", async () => {
  const failure = new Error("Gallery transform store is unavailable");
  let mimeReads = 0;
  const { inputs } = recordedWidgets({ deferred: {
    transformDefinitionRepo: () => { throw failure; },
    mediaContentTypeStore: () => { mimeReads += 1; return new InMemoryMediaContentTypeStore(); },
  } });
  assert.ok(inputs.galleryMedia);
  // The original binding evaluates deferred arguments synchronously before delegating to the resolver.
  assert.throws(() => inputs.galleryMedia!({ refs: [], context: { workspaceId: seededWorkspace.id, preview: false } }), error => error === failure);
  assert.equal(mimeReads, 0, "argument evaluation stops at the failed transform lookup");
});

test("memory widgets propagate resolver-registration failures unchanged", () => {
  const failure = new Error("Widget resolver registration failed");
  const unused = () => { throw new Error("Gallery ports must remain deferred on registration failure"); };
  assert.throws(() => createMemoryWidgets({ context: widgetContext(), deferred: {
    transformDefinitionRepo: unused, mediaContentTypeStore: unused,
  } }, { wireResolvers: () => { throw failure; } }), error => error === failure);
});
