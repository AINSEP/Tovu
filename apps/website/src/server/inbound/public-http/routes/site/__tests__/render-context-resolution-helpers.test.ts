import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import type { PublicPostRecord } from "@jini-ai/cms/posts/post";
import type { MediaRecord } from "#src/features/media/index";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { InMemoryTransformDefinitionRepo } from "#src/features/media/index";
import { resolveFeaturedImageForRender, resolveMediaAssetMetadataForRender, resolveMediaTransformVersionsForRender } from "../pages/render-context/media-metadata.js";
import { resolveHtmlEmbedsForRender } from "../pages/render-context/widgets.js";
import { htmlEmbedHostDeps, resolveSiteTitleForRender, resolveSiteTimeZoneForRender, siteTimeZoneDep } from "../pages/render-context/site-title.js";
import type { RouteDeps } from "#src/server/routes/types";
import { portFake } from "#src/server/__tests__/helpers/port-fake";

/**
 * @file Direct-import characterization for `pages.ts`'s exported `resolve*ForRender` helpers'
 * branches that no real HTTP request reaches:
 *
 * - `resolveHtmlEmbedsForRender`/`resolveMediaAssetMetadataForRender`'s `!post` guard — both are
 *   declared `post: PublicPostRecord | undefined`, but every real call site in `registerSiteRoutes`
 *   (`renderGenericPostPage`) only ever calls them with an already-resolved, defined `PublicPostRecord`,
 *   so the `!post` arm is unreachable through any real request and only reachable by calling the
 *   exported function directly, the same reason `resolveHtmlFormatContentMarkers` gets its own
 *   direct-import test file rather than relying on HTTP round trips alone.
 * - `resolveMediaAssetMetadataForRender`'s local `collectMediaRefAssetIds`/`isPlainObject` walk over
 *   an arbitrary TipTap-shaped `bodyJson` tree — every existing HTTP-level fixture authors a
 *   well-formed doc tree (real objects throughout), so the walk's own defensive handling of a
 *   malformed node (a bare primitive or a literal `null` sitting where an object was expected) has
 *   never actually run.
 *
 * 2026-09-11 addition — the generic `media` doc node's content-type plumbing: the tests above (and
 * `tiptap-render-contract.test.ts`'s own `media` rows) prove `render.ts`'s `renderDocMedia` dispatch
 * given a HAND-BUILT `mediaAssetMetadata` map. Neither proves the map itself gets built correctly
 * from a real `MediaRepoPort`/`MediaContentTypeStorePort` pair — that this function actually reads
 * `MediaContentTypeStorePort.getMany`, keyed by the resolved record's `source.sha256` (NOT by
 * `assetId`), and writes the result onto `contentType`. The test below is that missing link, using
 * `createRouteDeps()`'s real (in-memory) adapters end to end rather than a fake.
 */

function postRecord(overrides: Partial<PublicPostRecord> = {}): PublicPostRecord {
  return {
    id: "post-1",
    workspaceId: "workspace-local",
    title: "A post",
    slug: "a-post",
    bodyJson: { type: "doc", content: [] },
    bodyFormat: "doc",
    bodyHtml: null,
    status: "published",
    kind: "post",
    updatedAt: "2026-08-17T00:00:00.000Z",
    version: 1,
    ...overrides,
  } as PublicPostRecord;
}

test("the render time zone is read for the requested workspace, and an unwired host remains on UTC", async () => {
  const resolve = async ({ workspaceId }: { workspaceId: string }) => {
    if (workspaceId === "west") return "America/Los_Angeles";
    if (workspaceId === "east") return "Asia/Tokyo";
    throw new Error(`unrecognized workspace: ${workspaceId}`);
  };
  const siteTimeZone = { resolveTimeZone: resolve };
  assert.equal(await resolveSiteTimeZoneForRender({ workspaceId: "west", siteTimeZone }), "America/Los_Angeles");
  assert.equal(await resolveSiteTimeZoneForRender({ workspaceId: "east", siteTimeZone }), "Asia/Tokyo");
  assert.equal(await resolveSiteTimeZoneForRender({ workspaceId: "west" }), "UTC");
});

test("HTML embeds reuse the request's plugin session and zone without opening a second session", () => {
  const session = portFake<NonNullable<RouteDeps["pluginExportRender"]>>({});
  const siteTimeZone = { resolveTimeZone: async () => "Asia/Tokyo" };
  const pluginExports = portFake<NonNullable<RouteDeps["pluginExports"]>>({
    forRender: () => assert.fail("a request already owns the plugin session"),
  });
  const result = htmlEmbedHostDeps({ workspaceId: "embed-workspace", siteTimeZone, pluginExports, pluginExportRender: session });
  assert.equal(result.pluginExports, session);
  assert.equal(result.siteTimeZone, siteTimeZone);
  assert.deepEqual(siteTimeZoneDep({ workspaceId: "embed-workspace" }), {});
});

test("HTML embeds open a live plugin session when there is no request session and tolerate an unwired host", () => {
  const calls: unknown[] = [];
  const session = portFake<NonNullable<RouteDeps["pluginExportRender"]>>({});
  const pluginExports = portFake<NonNullable<RouteDeps["pluginExports"]>>({
    forRender: (required: { mode: string }) => { calls.push(required); return session; },
  });
  const result = htmlEmbedHostDeps({ workspaceId: "embed-workspace", pluginExports });
  assert.deepEqual(result, { pluginExports: session });
  assert.equal(result.pluginExports, session);
  assert.deepEqual(calls, [{ mode: "live" }]);
  assert.deepEqual(htmlEmbedHostDeps({ workspaceId: "embed-workspace" }), { pluginExports: undefined });
});

test("preserving authored titles reads the preservation marker before the explicit title and retains an unset title", async () => {
  const calls: unknown[] = [];
  let title: string | undefined = "Owner's explicit title";
  const deps = portFake<RouteDeps>({
    workspaceId: "title-workspace",
    siteTitlePreservationStore: { isPending: async (required: { workspaceId: string }) => { calls.push(["pending", required]); return false; } },
    seoDeps: { siteTitle: async (required: { workspaceId: string }) => { calls.push(["title", required]); return title; } },
  });
  assert.equal(await resolveSiteTitleForRender(deps, { preserveAuthoredFallback: true }), "Owner's explicit title");
  title = undefined;
  assert.equal(await resolveSiteTitleForRender(deps, { preserveAuthoredFallback: true }), undefined);
  assert.deepEqual(calls, [
    ["pending", { workspaceId: "title-workspace" }], ["title", { workspaceId: "title-workspace" }],
    ["pending", { workspaceId: "title-workspace" }], ["title", { workspaceId: "title-workspace" }],
  ]);
});

test("an explicit title read failure propagates to the authored-page fallback", async () => {
  const failure = new Error("explicit title unavailable");
  const deps = portFake<RouteDeps>({
    workspaceId: "title-workspace",
    siteTitlePreservationStore: { isPending: async () => false },
    seoDeps: { siteTitle: async () => { throw failure; } },
  });
  await assert.rejects(resolveSiteTitleForRender(deps, { preserveAuthoredFallback: true }), error => error === failure);
});

test("resolveHtmlEmbedsForRender: an undefined post short-circuits to undefined, never touching resolveHtmlPageEmbeds", async () => {
  const deps = createRouteDeps();
  const result = await resolveHtmlEmbedsForRender({ deps, post: undefined });
  assert.equal(result, undefined);
});

test("resolveHtmlEmbedsForRender: an html-format post with a null bodyHtml falls back to an empty string, not a crash", async () => {
  const deps = createRouteDeps();
  const post = postRecord({ bodyFormat: "html", bodyHtml: null });
  const result = await resolveHtmlEmbedsForRender({ deps, post });
  assert.deepEqual(result, new Map(), "the empty HTML fallback must resolve no embeds");
});

test("resolveMediaAssetMetadataForRender: an undefined post short-circuits to an empty map, never scanning for image assetIds", async () => {
  const deps = createRouteDeps();
  const result = await resolveMediaAssetMetadataForRender({ deps, post: undefined });
  assert.equal(result.size, 0);
});

test("resolveMediaAssetMetadataForRender: a malformed bodyJson tree (a bare primitive and a literal null among the content array) is walked without crashing", async () => {
  const deps = createRouteDeps();
  const post = postRecord({
    bodyJson: {
      type: "doc",
      // "just a string", a literal null, and a nested array all sit where a real TipTap node
      // object would be — none is a plain object, so `collectMediaRefAssetIds`'s own `isPlainObject`
      // guard must reject each one instead of crashing on `node.type`/`node.attrs` lookups.
      content: ["just a string", null, [{ type: "paragraph", content: null }]],
    },
  });
  const result = await resolveMediaAssetMetadataForRender({ deps, post });
  assert.equal(result.size, 0, "no real image node exists anywhere in this malformed tree, so nothing should resolve");
});

test("resolveMediaAssetMetadataForRender: an image node whose attrs is itself an array (not a plain object) is skipped, not crashed on", async () => {
  const deps = createRouteDeps();
  const post = postRecord({
    bodyJson: {
      type: "doc",
      // isPlainObject's own `!Array.isArray(value)` arm is only exercised when something that IS
      // an array is handed to it as a value that isn't the top-level walked `node` itself (that
      // case is already handled by collectMediaRefAssetIds's own `Array.isArray(node)` branch one
      // level up) -- `attrs` being an array is the other call site (`isPlainObject(node.attrs)`).
      content: [{ type: "image", attrs: ["not", "a", "real", "attrs", "object"] }],
    },
  });
  const result = await resolveMediaAssetMetadataForRender({ deps, post });
  assert.equal(result.size, 0, "an array-shaped attrs must be rejected by isPlainObject, not read as a real attrs object");
});

/** A minimal, fully-specified `MediaRecord` — every field explicit (no partial/defaulting helper)
 *  since this is the one place this file constructs one directly against the real repo, not through
 *  `uploadMedia`'s own defaulting. */
function mediaRecord(overrides: Partial<MediaRecord> = {}): MediaRecord {
  return {
    id: "asset-1",
    workspaceId: "workspace-local",
    title: "Asset",
    slug: "asset",
    alt: "",
    caption: "",
    credit: "",
    source: { sha256: "sha-1" },
    status: "active",
    createdAt: "2026-09-11T00:00:00.000Z",
    updatedAt: "2026-09-11T00:00:00.000Z",
    version: 1,
    width: null,
    height: null,
    cssClass: null,
    htmlAttributes: null,
    ...overrides,
  };
}

test(
  "resolveMediaAssetMetadataForRender: a media node's assetId resolves contentType through the REAL mediaRepo/mediaContentTypeStore pair, keyed by the resolved record's source.sha256 (not by assetId) — the end-to-end plumbing render.ts's renderDocMedia dispatch depends on, not just its own hand-built-map contract tests",
  async () => {
    const deps = createRouteDeps();
    await deps.mediaRepo.save(mediaRecord({ id: "asset-vid-1", source: { sha256: "sha-video-1" } }));
    // Deliberately a DIFFERENT sha256 than the one just saved — proves the lookup is keyed by the
    // BYTES' identity, not by assetId: if this function mistakenly kept the id as the key, this red
    // herring would be read instead and the assertion below would see the wrong (or no) type.
    await deps.mediaContentTypeStore.set({ workspaceId: "workspace-local", sha256: "sha-unrelated", contentType: "image/png" });
    await deps.mediaContentTypeStore.set({ workspaceId: "workspace-local", sha256: "sha-video-1", contentType: "video/mp4" });
    const post = postRecord({
      bodyJson: { type: "doc", content: [{ type: "media", attrs: { assetId: "asset-vid-1", transformName: "public" } }] },
    });

    const result = await resolveMediaAssetMetadataForRender({ deps, post });

    assert.deepEqual(result.get("asset-vid-1"), {
      width: null,
      height: null,
      cssClass: null,
      htmlAttributes: null,
      slug: "asset",
      sha256: "sha-video-1",
      contentType: "video/mp4",
    });
  }
);

test(
  "resolveMediaAssetMetadataForRender: an asset whose blob has never been sniffed (no mediaContentTypeStore entry for its sha256) resolves contentType: null, not a crash or a fabricated guess",
  async () => {
    const deps = createRouteDeps();
    await deps.mediaRepo.save(mediaRecord({ id: "asset-unsniffed-1", source: { sha256: "sha-unsniffed-1" } }));
    const post = postRecord({
      bodyJson: { type: "doc", content: [{ type: "media", attrs: { assetId: "asset-unsniffed-1", transformName: "public" } }] },
    });

    const result = await resolveMediaAssetMetadataForRender({ deps, post });

    assert.deepEqual(result.get("asset-unsniffed-1"), {
      width: null,
      height: null,
      cssClass: null,
      htmlAttributes: null,
      slug: "asset",
      sha256: "sha-unsniffed-1",
      contentType: null,
    });
  }
);

test("resolveMediaAssetMetadataForRender: image AND media ref nodes are collected in document (pre-order) order, through nested content", async () => {
  const deps = createRouteDeps();
  for (const id of ["asset-a", "asset-b", "asset-c"]) await deps.mediaRepo.save(mediaRecord({ id, slug: id, source: { sha256: `sha-${id}` } }));
  const bodyJson: PublicPostRecord["bodyJson"] = { type: "doc", content: [
    { type: "bulletList", content: [{ type: "listItem", content: [{ type: "image", attrs: { assetId: "asset-a" } }] }] },
    { type: "media", attrs: { assetId: "asset-b" } },
    { type: "image", attrs: { assetId: "asset-c" } },
    { type: "paragraph", attrs: { assetId: "not-a-media-node" } },
  ] };
  const result = await resolveMediaAssetMetadataForRender({ deps, post: postRecord({ bodyJson }) });
  assert.deepEqual([...result.keys()], ["asset-a", "asset-b", "asset-c"]);
});

test("featured-image resolution joins the real asset, content type and public transform into versioned theme data", async () => {
  const deps = {
    ...createRouteDeps(),
    transformDefinitionRepo: new InMemoryTransformDefinitionRepo({}, { initialRows: [{
      id: "public-transform", workspaceId: "workspace-local", name: "public", version: 7,
      params: { format: "webp" }, owner: "core", createdAt: "2026-08-17T00:00:00.000Z",
    }] }),
  };
  await deps.mediaRepo.save(mediaRecord({ id: "cover", slug: "launch-cover", width: 1200, height: 630, source: { sha256: "0123456789abcdef".repeat(4) } }));
  await deps.mediaContentTypeStore.set({ workspaceId: "workspace-local", sha256: "0123456789abcdef".repeat(4), contentType: "image/jpeg" });
  assert.deepEqual(await resolveMediaTransformVersionsForRender(deps), new Map([["public", 7]]));
  assert.deepEqual(await resolveFeaturedImageForRender({ deps, post: postRecord({ title: "Launch notes", featuredMediaId: "cover" }) }), {
    url: "/m/launch-cover/public.v7/image.jpg?v=0123456789ab", alt: "Launch notes", width: 1200, height: 630,
  });
});

test("featured-image resolution returns null when an image has no public transform", async () => {
  const deps = { ...createRouteDeps(), transformDefinitionRepo: new InMemoryTransformDefinitionRepo({}, { initialRows: [] }) };
  await deps.mediaRepo.save(mediaRecord({ id: "cover", width: 1200, height: 630 }));
  await deps.mediaContentTypeStore.set({ workspaceId: "workspace-local", sha256: "sha-1", contentType: "image/jpeg" });
  const post = postRecord({ featuredMediaId: "cover" });
  assert.deepEqual((await resolveMediaAssetMetadataForRender({ deps, post })).get("cover"), {
    width: 1200, height: 630, cssClass: null, htmlAttributes: null, slug: "asset", sha256: "sha-1", contentType: "image/jpeg",
  });
  assert.deepEqual(await resolveMediaTransformVersionsForRender(deps), new Map());
  assert.equal(await resolveFeaturedImageForRender({ deps, post }), null);
});
