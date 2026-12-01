import { bindAssetDestinationDeps } from '#src/server/runtime/composition/asset-tool-host';
import { requireAssetDestination, prepareAssetWrites, writeAssetFiles } from '@jini-ai/cms/asset-transfer/asset-destinations';
import { refuseUnexpectedKeysPort as refuseUnexpectedKeys, ToolInputError, ToolPermissionDeniedError, type ToolExecutionContext } from '@jini-ai/core';
import { approvalToolHandler } from '#src/contracts/core/human-confirm';
import { describeWriteBatch } from '@jini-ai/cms/fs-files/tool-registrations';
import { ASSET_SOURCE_SCHEMA, readAssetSource, resolveAssetSource, type AssetToolDeps } from '#src/features/asset-transfer/asset-sources';
import { buildImageTransformAgentToolCatalog } from '@jini-ai/cms/media/site-transform/tool';
import { FsFilePathError } from '@jini-ai/platform/fs/guarded-reader';
import { FsWriteInputError } from '@jini-ai/cms/fs-files/write-files';
import { isImportShapeRejection } from '#src/features/media-import/tool-registrations';
import { SharpImageTransformer } from "@jini-ai/cms/media/node";
import { trashMedia } from "@jini-ai/cms/media";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import sharp from "sharp";
import { nativeToolMetadata } from "#src/contracts/core/tool-metadata/index";

import { FS_FILES_CUSTOM_ROOT_MANAGE_PERMISSION } from "@jini-ai/cms/fs-files/custom-root-permission";
import { IMAGE_TRANSFORM_TOOL_ID, buildImageTransformRegistrations, contributeImageTransformTools, imageTransformDerivedRisk } from "@jini-ai/cms/media/site-transform/tool";

/**
 * @file `image_transform` as the agent calls it: source resolution through the fs-files roots,
 * inspect/dryRun writing nothing, the picked folder going through the fs_write_files card, and a
 * theme destination through the theme binary writer. Every fixture is a temp dir.
 */

import { assetToolHarness, until } from "../../fs-files/__tests__/asset-tool-fixture.js";
const harness = (t: TestContext, options = {}) => assetToolHarness(t, { ...options, build: (deps, surfaces) => buildImageTransformRegistrations({ deps: {
  destination: bindAssetDestinationDeps({ deps }), source: { readAsset: input => readAssetSource({ deps, ...input }) },
  imageCodec: new SharpImageTransformer(), refuseUnexpectedKeys,
  isFsShapeRejection: ({ error }) => error instanceof FsFilePathError || error instanceof FsWriteInputError,
  isThemeShapeRejection: input => deps.assetHost.isThemeShapeRejection(input), isImportShapeRejection,
}, surfaces, catalog: buildImageTransformAgentToolCatalog({ sourceSchema: ASSET_SOURCE_SCHEMA, fsReadPermission: 'content.read' }),
  approval: { approvalToolHandler, describeWriteBatch: ({ batch, toolId }) => describeWriteBatch(batch, { toolId }) },
  destinationKit: { requireAssetDestination, prepareAssetWrites, writeAssetFiles } }), toolId: IMAGE_TRANSFORM_TOOL_ID });

const SOURCE = { root: "site", path: "logo.png" };
const FAVICONS = [{ path: "favicon.ico", format: "ico", icoSizes: [16, 32, 48] }, { path: "apple-touch-icon.png", format: "png", resize: { width: 180, height: 180, fit: "contain" } }];
const listing = (dir: string) => fs.readdirSync(dir, { recursive: true }).map(String).sort();

test("catalog, risk, metadata and contributor agree", () => {
  assert.equal(imageTransformDerivedRisk.get(IMAGE_TRANSFORM_TOOL_ID), "mutates-durable-state");
  assert.deepEqual(nativeToolMetadata.byId[IMAGE_TRANSFORM_TOOL_ID]?.approval, { class: "edit", confirmation: "policy" });
  assert.equal(contributeImageTransformTools({ catalog: buildImageTransformAgentToolCatalog({ sourceSchema: ASSET_SOURCE_SCHEMA, fsReadPermission: 'content.read' }),
    approval: { approvalToolHandler, describeWriteBatch: ({ batch, toolId }) => describeWriteBatch(batch, { toolId }) },
    destinationKit: { requireAssetDestination, prepareAssetWrites, writeAssetFiles },
    bindDeps: ({ deps }: { deps: AssetToolDeps & { imageCodec: SharpImageTransformer } }) => ({ destination: bindAssetDestinationDeps({ deps }),
      source: { readAsset: input => readAssetSource({ deps, ...input }) }, imageCodec: deps.imageCodec, refuseUnexpectedKeys,
      isFsShapeRejection: ({ error }) => error instanceof FsFilePathError || error instanceof FsWriteInputError,
      isThemeShapeRejection: input => deps.assetHost.isThemeShapeRejection(input), isImportShapeRejection }),
  }).domain, "image-transform");
});

test("inspect (no outputs) reads the source, reports sizes, and writes nothing anywhere", async (t) => {
  const h = await harness(t, { custom: "picked" });
  const before = listing(h.base);
  const inspected = await h.call({ source: SOURCE }) as { source: unknown; applied: boolean; outputs: unknown[] };
  assert.equal(inspected.applied, false);
  assert.deepEqual(inspected.outputs, []);
  assert.deepEqual(inspected.source, { format: "png", width: 200, height: 100, hasAlpha: true, bytes: fs.statSync(path.join(h.site, "logo.png")).size });
  assert.equal(h.emitted.length, 0, "an inspect asks nothing");
  assert.deepEqual(listing(h.base), before);
});

test("a source outside the allowed roots is refused before any decode", async (t) => {
  const h = await harness(t);
  for (const source of [{ root: "site", path: "../outside.png" }, { root: "repo", path: "outside.png" }, { root: "site", path: "/etc/hosts" }, { mediaId: "m1" }]) {
    await assert.rejects(() => h.call({ source }), `refused: ${JSON.stringify(source)}`);
  }
});

test("picked-folder destination goes through the fs_write_files card: no channel = nothing written; cancel = nothing; confirm = exact files", async (t) => {
  const h = await harness(t, { custom: "picked" });
  await assert.rejects(() => h.call({ source: SOURCE, outputs: FAVICONS, destination: { kind: "picked" } }, false), /NO_CONFIRMATION_CHANNEL/);
  assert.deepEqual(listing(h.picked), ["logo.png"]);

  const declined = h.call({ source: SOURCE, outputs: FAVICONS, destination: { kind: "picked" } });
  await until(() => h.emitted.length === 1);
  const card = JSON.stringify(h.emitted[0]?.payload);
  for (const expected of ["favicon.ico", "apple-touch-icon.png", "2 file(s)", h.picked]) assert.ok(card.includes(expected), `card shows ${expected}`);
  h.answer("cancel");
  assert.equal((await declined as { applied: boolean }).applied, false);
  assert.deepEqual(listing(h.picked), ["logo.png"]);
  assert.ok(h.permissions.includes(FS_FILES_CUSTOM_ROOT_MANAGE_PERMISSION));
});

test("confirming the card writes the rendered ico with its requested sizes", async (t) => {
  const h = await harness(t, { custom: "picked" });
  const pending = h.call({ source: SOURCE, outputs: FAVICONS, destination: { kind: "picked" } });
  await until(() => h.emitted.length === 1);
  h.answer("confirm");
  assert.deepEqual((await pending as { written: string[] }).written, ["favicon.ico", "apple-touch-icon.png"]);
  const ico = fs.readFileSync(path.join(h.picked, "favicon.ico"));
  assert.deepEqual([ico.readUInt16LE(4), ico[6], ico[22], ico[38]], [3, 16, 32, 48]);
  assert.equal((await sharp(path.join(h.picked, "apple-touch-icon.png")).metadata()).width, 180);
});

test("a principal without the destination's permission is refused before any card or write", async (t) => {
  const h = await harness(t, { custom: "picked", allowed: (p: string) => p !== FS_FILES_CUSTOM_ROOT_MANAGE_PERMISSION });
  const settled = h.call({ source: SOURCE, outputs: FAVICONS, destination: { kind: "picked" } }).then(() => "resolved", () => "rejected");
  assert.equal(await Promise.race([settled, until(() => h.emitted.length > 0).then(() => "carded")]), "rejected");
  assert.equal(h.emitted.length, 0);
  assert.deepEqual(listing(h.picked), ["logo.png"]);
});

test("theme destination writes through the theme binary writer, no card, and reloads the theme", async (t) => {
  const h = await harness(t);
  const result = await h.call({ source: SOURCE, outputs: [{ path: "assets/og.webp", format: "webp", resize: { width: 120, height: 63, fit: "cover" } }], destination: { kind: "theme", themeId: "match" } }) as { written: string[]; status: string };
  assert.deepEqual(result.written, ["assets/og.webp"]);
  assert.equal(h.emitted.length, 0);
  assert.ok(h.permissions.includes("theme.edit"));
  const meta = await sharp(path.join(h.themesDir, "match", "assets", "og.webp")).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["webp", 120, 63]);
  await assert.rejects(() => h.call({ source: SOURCE, outputs: [{ path: "../escape.png", format: "png" }], destination: { kind: "theme", themeId: "match" } }));
  assert.equal(fs.existsSync(path.join(h.themesDir, "escape.png")), false);
});

test("an unknown theme destination is a caller error that carries the tool's schema", async (t) => {
  // Theme shape errors (`isShapeRejection`) must be classed as caller errors, so the refusal
  // publishes the schema back instead of surfacing as an undecorated failure.
  const h = await harness(t);
  await assert.rejects(
    () => h.call({ source: SOURCE, outputs: [{ path: "assets/og.png", format: "png" }], destination: { kind: "theme", themeId: "no-such-theme" } }),
    new RegExp(`Schema for '${IMAGE_TRANSFORM_TOOL_ID}'`),
  );
});

test("a write without a destination, an unknown destination, and ico into the media library are refused", async (t) => {
  const h = await harness(t);
  await assert.rejects(() => h.call({ source: SOURCE, outputs: FAVICONS }), /destination/);
  await assert.rejects(() => h.call({ source: SOURCE, outputs: FAVICONS, destination: { kind: "bad" } }), /destination/);
  await assert.rejects(() => h.call({ source: SOURCE, outputs: FAVICONS, destination: { kind: "media" } }), /ico/);
});


test("picked, theme and media sources use the shared asset reader", async t => {
  const h = await harness(t);
  const picked = await h.call({ source: { root: "picked", path: "logo.png" } }) as { source: { width: number } };
  assert.equal(picked.source.width, 200);
  fs.mkdirSync(path.join(h.theme, "assets")); fs.writeFileSync(path.join(h.theme, "assets/logo.png"), h.png);
  const themed = await h.call({ source: { root: "theme", themeId: "match", path: "assets/logo.png" } }) as { source: { width: number } };
  assert.equal(themed.source.width, 200);
  const imported = await h.call({ source: SOURCE, outputs: [{ path: "small.png", format: "png", resize: { width: 40 } }], destination: { kind: "media" } }) as { media: { id: string }[] };
  const inspected = await h.call({ source: { root: "media", path: imported.media[0]!.id } }) as { source: { width: number; height: number } };
  assert.deepEqual([inspected.source.width, inspected.source.height], [40, 20]);
  assert.ok(h.permissions.includes("media.read"));
});

test("site destinations use the existing batch approval and guarded writer", async t => {
  const h = await harness(t);
  const input = { source: SOURCE, outputs: [{ path: "public/social.png", format: "png" }], destination: { kind: "site" } };
  await assert.rejects(() => h.call(input, false), /NO_CONFIRMATION_CHANNEL/);
  const pending = h.call(input); await until(() => h.emitted.length > 0);
  assert.equal(fs.existsSync(path.join(h.site, "public/social.png")), false);
  h.answer("confirm");
  const result = await pending as { applied: boolean; written: string[] };
  assert.equal(result.applied, true);
  assert.equal(Object.hasOwn(result, 'failed'), false);
  assert.deepEqual(result.written, ["public/social.png"]);
  assert.equal((await sharp(path.join(h.site, "public/social.png")).metadata()).width, 200);
});

test("denied source files and symlinks are refused even inside the selected folder", async t => {
  const h = await harness(t);
  fs.writeFileSync(path.join(h.picked, ".env"), "private");
  fs.symlinkSync(path.join(h.picked, "logo.png"), path.join(h.picked, "link.png"));
  for (const p of [".env", "link.png", "../outside.png"]) await assert.rejects(() => h.call({ source: { root: "picked", path: p } }));
  assert.equal(h.emitted.length, 0);
});

test("media source cap is checked before the blob payload is fetched", async t => {
  const h = await harness(t);
  const imported = await h.call({ source: SOURCE, outputs: [{ path: "small.png", format: "png" }], destination: { kind: "media" } }) as { media: { id: string }[] };
  h.deps.blobStore.sizeOf = async () => 26 * 1024 * 1024;
  const get = t.mock.method(h.deps.blobStore, "get");
  await assert.rejects(() => h.call({ source: { root: "media", path: imported.media[0]!.id } }), /exceeds/);
  assert.equal(get.mock.callCount(), 0);
});

test("a missing or trashed Library source refuses before reading its stored bytes", async t => {
  const h = await harness(t);
  const imported = await h.call({
    source: SOURCE, outputs: [{ path: "small.png", format: "png" }], destination: { kind: "media" },
  }) as { media: { id: string }[] };
  const id = imported.media[0]!.id;
  const get = t.mock.method(h.deps.blobStore, "get");
  const ctx: ToolExecutionContext = {
    executionId: "asset-preview", principal: { id: "owner-1" }, run: { id: "run-1" },
    input: {}, signal: new AbortController().signal,
  };
  const read = (assetId: string) => readAssetSource({
    deps: h.deps, ctx, input: { root: "media", path: assetId }, maxBytes: 10_000,
  });

  const active = await read(id);
  assert.equal(active.path, "small.png");
  assert.ok(active.bytes.length > 0);
  assert.equal(get.mock.callCount(), 1);

  const input = { workspaceId: h.deps.workspaceId, id };
  await trashMedia({ deps: h.deps, input });
  assert.equal((await h.deps.mediaRepo.findById(input))?.status, "trashed");
  for (const refused of [id, "absent-media"]) {
    await assert.rejects(read(refused), (error: unknown) => error instanceof ToolInputError &&
      error.message === "Restore this media item from Trash before using its file");
    assert.equal(get.mock.callCount(), 1);
  }
});


test('site prepared writer reports a named partial failure after confirmation', async t => {
  const h = await harness(t);
  const pending = h.call({ source: SOURCE, outputs: [{ path: 'a.png', format: 'png' }, { path: 'b.png', format: 'png' }], destination: { kind: 'site' } });
  await until(() => h.emitted.length > 0);
  fs.mkdirSync(path.join(h.site, 'b.png'));
  h.answer('confirm');
  const result = await pending as { applied: boolean; written: string[]; failed: { path: string }; notWritten: string[] };
  assert.equal(result.applied, false);
  assert.deepEqual(result.written, ['a.png']);
  assert.equal(result.failed.path, 'b.png');
  assert.deepEqual(result.notWritten, []);
});

for (const [type, filename] of [
  ['image/jpeg', 'identity.jpg'], ['image/svg+xml', 'identity.svg'],
  ['image/x-icon', 'identity.ico'], ['image/png', 'identity.png'],
] as const) {
  test(`a Library source uses ${filename} for the sniffed ${type} and preserves original bytes`, async t => {
    const h = await harness(t);
    await h.call({ source: SOURCE, outputs: [{ path: 'identity.png', format: 'png' }], destination: { kind: 'media' } });
    const stored: Uint8Array[] = [];
    const get = h.deps.blobStore.get.bind(h.deps.blobStore);
    t.mock.method(h.deps.blobStore, 'get', async (...args: Parameters<typeof get>) => {
      const bytes = await get(...args);
      assert.ok(bytes);
      stored.push(bytes);
      return bytes;
    });
    const sniffed: Uint8Array[] = [];
    // The host owns sniffing; this adapter owns the portable display filename and byte delivery.
    const deps = { ...h.deps, assetHost: { ...h.deps.assetHost,
      sniffThemeImportType: ({ bytes }: { bytes: Uint8Array }) => { sniffed.push(bytes); return type; },
    } };
    const actual = await readAssetSource({ deps, ctx: {
      executionId: 'suffix', principal: { id: 'owner-1' }, run: { id: 'run-1' },
      input: {}, signal: new AbortController().signal,
    }, input: { root: 'media', path: 'identity' }, maxBytes: 10_000 });
    assert.equal(stored.length, 1);
    const original = Buffer.from(stored[0]!);
    assert.equal(original.length > 0, true);
    assert.deepEqual(sniffed, [original]);
    assert.deepEqual(actual, { path: filename, bytes: original });
  });
}

test('a denied Library source checks media.read before looking up or fetching the original', async t => {
  const h = await harness(t, { allowed: (permission: string) => permission !== 'media.read' });
  const imported = await h.call({ source: SOURCE, outputs: [{ path: 'private.png', format: 'png' }], destination: { kind: 'media' } }) as { media: { id: string }[] };
  const lookup = t.mock.method(h.deps.mediaRepo, 'findById');
  const get = t.mock.method(h.deps.blobStore, 'get');
  const requests: unknown[] = [];
  const authorize = h.deps.authorize;
  const deps = { ...h.deps, authorize: async (input: Parameters<typeof authorize>[0]) => {
    requests.push(input); return authorize(input);
  } };
  await assert.rejects(readAssetSource({ deps, ctx: {
    executionId: 'denied', principal: { id: 'owner-1' }, run: { id: 'run-1' },
    input: {}, signal: new AbortController().signal,
  }, input: { root: 'media', path: imported.media[0]!.id }, maxBytes: 10_000 }), error =>
    error instanceof ToolPermissionDeniedError && error.permission === 'media.read' &&
    error.message === "principal 'owner-1' is not authorized for 'media.read' (matched)");
  assert.deepEqual(requests, [{ workspaceId: 'ws', principalId: 'owner-1', permission: 'media.read', entityType: 'media' }]);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(get.mock.callCount(), 0);
});

test('a theme source outside the bound site is refused even when its file exists', async t => {
  const h = await harness(t);
  const theme = h.deps.assetHost.findTheme({ themeId: 'match' });
  const deps = { ...h.deps, assetHost: { ...h.deps.assetHost,
    findTheme: () => ({ ...theme, dir: h.picked }),
  } };
  assert.deepEqual(fs.readFileSync(path.join(h.picked, 'logo.png')), h.png);
  await assert.rejects(readAssetSource({ deps, ctx: {
    executionId: 'outside-theme', principal: { id: 'owner-1' }, run: { id: 'run-1' },
    input: {}, signal: new AbortController().signal,
  }, input: { root: 'theme', themeId: 'match', path: 'logo.png' }, maxBytes: 10_000 }), error =>
    error instanceof FsFilePathError && /resolves outside the allowed root/.test(error.message));
});

test('an unsupported local source root is refused after the exact fs-root authorization', async t => {
  const h = await harness(t);
  const requests: unknown[] = [];
  const deps = { ...h.deps, authorize: async (input: Parameters<AssetToolDeps['authorize']>[0]) => {
    requests.push(input); return { allowed: true, reason: 'matched' };
  } };
  await assert.rejects(resolveAssetSource({ deps, ctx: {
    executionId: 'bad-root', principal: { id: 'owner-1' }, run: { id: 'run-1' },
    input: {}, signal: new AbortController().signal,
  }, source: { root: 'repo', path: 'logo.png' } }), error =>
    error instanceof ToolInputError && error.message === 'source.root must be site, picked, theme, media or url');
  assert.deepEqual(requests, [{ workspaceId: 'ws', principalId: 'owner-1', permission: 'content.read', entityType: 'fs-root', entityId: 'repo' }]);
});
