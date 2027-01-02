import { resolveMediaPublicUrls } from "#src/features/media/public-urls";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { createTempSiteLayoutFixture, testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ToolInputError, type ToolExecutionContext, type BatchResult } from "@jini-ai/core";
import { ForbiddenError } from "@jini-ai/cms/core";
import {
  InMemoryAssetBlobRepo,
  InMemoryAssetRenditionRepo,
  InMemoryBlobStore,
  InMemoryMediaRepo,
  InMemoryTransformDefinitionRepo,
} from "@jini-ai/cms/media";
import { InMemoryMediaContentTypeStore } from "@jini-ai/cms/media/site/content-type-store";
import { MAX_UPLOAD_BYTES as TOVU_MAX_UPLOAD_BYTES } from "@tovu/contracts/upload-limits";
import { FS_ROOT_IDS } from "../../fs-files/layout.js";
import { buildMediaImportAgentToolCatalog } from "@jini-ai/cms/media/site-import/agent-tools";
import { FS_FOLDER_READ_RECOVERY } from "@tovu/contracts/fs-folder-recovery";
import type { MediaImportToolDeps } from "@jini-ai/cms/media/site-import/bindings";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { applyBatchInputs } from "../../../assistant/batch-tool-inputs.js";
import { invokeRegisteredTool } from "#src/assistant/__tests__/fixtures/execute-registered-tool";

/** t06: real local reads, validator, upload service and in-memory storage; no ports or network. */
const TOOL = "media_import_local_file";
const mediaImportAgentToolCatalog = buildMediaImportAgentToolCatalog({ fsRootIds: FS_ROOT_IDS, fsFolderReadRecovery: FS_FOLDER_READ_RECOVERY, mediaAssetReadToolId: "content_read.media_asset" });
const LOCAL_IMPORT_MAX_ITEMS = 50;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=", "base64");
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from("ftypisom"), Buffer.from([0, 0, 0, 0]), Buffer.from("isomiso2avc1mp41")]);
const RECOVERY = 'Ask the owner to pick that folder with the chat composer folder button (or drop the folder onto the composer), then call fs_list_files with root:"custom" and media_import_local_file with root:"custom" and the file path relative to that folder. Alternatively, ask the owner to attach the file to this chat, then use media_promote_chat_attachment.';
interface Result {
  media: { id: string; slug: string; title: string; alt: string; caption: string; credit: string; sha256: string; status: string; version: number; publicUrl: string | null; sourceUrl: string };
}
/** The host deps Jini's media bindings receive, plus the call-scoped filesystem level Tovu adds. */
type MediaImportTestDeps = MediaImportToolDeps & { filesystemAccess?: () => "local-full" | "restricted" };
async function setup(t: test.TestContext, options: { allow?: boolean; maxBytes?: number; unsetCustom?: boolean } = {}) {
  const { buildMediaImportRegistrations, contributeMediaImportTools } = await import("../tool-registrations.js");
  const { mediaImportDerivedRisk } = await import("@jini-ai/cms/media/site-import/tool-registrations");
  const siteLayouts = createTempSiteLayoutFixture({});
  const parent = siteLayouts.siteDir;
  const rootPath = path.join(parent, "root");
  fs.mkdirSync(rootPath);
  t.after(() => { t.mock.restoreAll(); siteLayouts.cleanup(); });
  const authorizeCalls: unknown[] = [];
  let resolutions = 0;
  let ids = 0;
  const deps: MediaImportTestDeps = testSiteLayoutContext({ ...siteLayouts.deps,
    createHash,
    siteBinding: { ...siteLayouts.deps.siteBinding, dir: rootPath },
    workspaceId: "ws-local", clock: createFakeClock({ startIso: "2026-10-01T00:00:00.000Z" }), idGen: { newId: () => `local-${++ids}` },
    mediaRepo: new InMemoryMediaRepo({}), assetBlobRepo: new InMemoryAssetBlobRepo({}), assetRenditionRepo: new InMemoryAssetRenditionRepo({}),
    blobStore: new InMemoryBlobStore(), mediaContentTypeStore: new InMemoryMediaContentTypeStore(), transformDefinitionRepo: new InMemoryTransformDefinitionRepo({}),
    mediaImportHttpClient: { send: async () => { assert.fail("local import must not use HTTP"); } },
    authorize: async (request) => { authorizeCalls.push(request); return { allowed: options.allow !== false, reason: "no_grant" }; },
    resolveRoots: () => { resolutions++; return { repo: rootPath, site: rootPath, custom: options.unsetCustom ? undefined : rootPath }; },
    mediaImportLocalMaxBytes: options.maxBytes,
  });
  const putSpy = t.mock.method(deps.blobStore, "put");
  function registration() {
    const found = buildMediaImportRegistrations({ deps, resolvePublicUrls: resolveMediaPublicUrls }, {}).find((r) => r.descriptor.id === TOOL);
    assert.ok(found, "media_import_local_file must be wired");
    return found;
  }
  async function run(input: Record<string, unknown>): Promise<Result> {
   
    const ctx: ToolExecutionContext = { input, executionId: "exec", principal: { id: "owner" }, run: { id: "run" }, signal: new AbortController().signal };
    return await registration().handler(ctx) as Result;
  }
  async function noWrites() {
    assert.equal(putSpy.mock.callCount(), 0);
    assert.deepEqual(await deps.mediaRepo.list({ workspaceId: "ws-local" }), []);
    assert.deepEqual(await deps.mediaContentTypeStore.getMany({ workspaceId: "ws-local", sha256s: [createHash("sha256").update(PNG).digest("hex")] }), new Map());
  }
  return { parent, rootPath, deps, registration, run, noWrites, putSpy, authorizeCalls, contributeMediaImportTools, mediaImportDerivedRisk, resolutions: () => resolutions };
}
function rejection(message: string) {
  return (error: unknown) => {
    assert.ok(error instanceof ToolInputError, `expected ToolInputError, received ${error instanceof Error ? error.name : typeof error}`);
    const definition = mediaImportAgentToolCatalog.find((tool) => tool.name === TOOL);
    assert.ok(definition);
    // The decorated rejection ends the reason with exactly one period (Jini 0.7.5 no longer doubles it).
    const sentence = message.endsWith(".") ? message : `${message}.`;
    assert.equal(error.message, `${sentence} Fix the input and retry — this will not resolve on retry without an input change. Schema for '${TOOL}': ${JSON.stringify(definition.inputSchema)}`);
    return true;
  };
}

test("the assistant imports a local SVG logo, persists sanitized bytes and returns its original URL", async (t) => {
  const f = await setup(t);
  fs.writeFileSync(path.join(f.rootPath, "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" onload="alert(1)"><script>alert(1)</script><foreignObject/><path d="M0 0h12v12z"/></svg>');
  const { media } = await f.run({ root: "custom", path: "logo.svg" });
  const blob = await f.deps.assetBlobRepo.findByHash({ workspaceId: "ws-local", sha256: media.sha256 });
  assert.ok(blob);
  const bytes = await f.deps.blobStore.get({ storageKey: blob.storageKey });
  assert.doesNotMatch(Buffer.from(bytes).toString(), /script|onload|foreignObject|alert/);
  assert.match(Buffer.from(bytes).toString(), /viewBox="0 0 12 12"/);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), media.sha256);
  assert.equal(media.publicUrl, `/m/${media.slug}/original.svg?v=${media.sha256.slice(0, 12)}`);
});

test('s5: local import reads the owner-picked external folder through the normal upload pipeline', async t => {
  const f = await setup(t);
  const picked = path.join(f.parent, 'Additional Assets');
  fs.mkdirSync(picked);
  fs.writeFileSync(path.join(picked, 'hero.png'), PNG);
  f.deps.resolveRoots = () => ({ repo: f.parent, site: f.rootPath, custom: picked });
  for (const source of ['hero.png', path.join(picked, 'hero.png')]) {
    const { media } = await f.run({ root: 'custom', path: source });
    assert.equal(media.sha256, createHash('sha256').update(PNG).digest('hex'));
    assert.equal(media.status, 'active');
  }
  await assert.rejects(f.run({ root: 'custom', path: '../not-picked.png' }), /folder button.*root.*custom/);
});

test('local-full imports an absolute path outside every root; restricted refuses it and the deny list still holds', async t => {
  const f = await setup(t);
  const outside = path.join(f.parent, 'outside-clip.png');
  fs.writeFileSync(outside, PNG);
  f.deps.filesystemAccess = () => 'local-full';
  const { media } = await f.run({ root: 'site', path: outside });
  assert.equal(media.sha256, createHash('sha256').update(PNG).digest('hex'));

  f.deps.filesystemAccess = () => 'restricted';
  await assert.rejects(f.run({ root: 'site', path: outside }), /must be relative to the root|outside the allowed root/);

  fs.writeFileSync(path.join(f.parent, '.env'), 'SECRET=1');
  f.deps.filesystemAccess = () => 'local-full';
  await assert.rejects(f.run({ root: 'site', path: path.join(f.parent, '.env') }), /denied filename pattern/);
});

test("local import batches eleven images, preserves per-item errors and keeps the shared cap", async (t) => {
  const f = await setup(t);
  fs.writeFileSync(path.join(f.rootPath, "photo.png"), PNG);
  const registration = applyBatchInputs({ registrations: [f.registration()] })[0]!;
  const schema = registration.descriptor.inputSchema as { required?: unknown; properties: { items: { maxItems: number } } };
  assert.equal(schema.required, undefined);
  assert.equal(schema.properties.items.maxItems, LOCAL_IMPORT_MAX_ITEMS);
  assert.match(registration.descriptor.description ?? "", /Batch:.*items:/);
  const ctx: ToolExecutionContext = { input: {}, executionId: "exec-batch", principal: { id: "owner" }, run: { id: "run" }, signal: new AbortController().signal };
  // Jini 9ba8a52e requires merged items to re-enter the executor's policy/approval gate.
  await assert.rejects(invokeRegisteredTool(registration, { ...ctx, input: { items: Array.from({ length: LOCAL_IMPORT_MAX_ITEMS + 1 }, () => ({ root: "site", path: "photo.png" })) } }), /the most one call takes is 50/);
  await f.noWrites();
  assert.equal(f.resolutions(), 0);
  const items = Array.from({ length: 11 }, (_, index) => ({ path: "photo.png", title: `Photo ${index}`, alt: `Alt ${index}` }));
  const result = await invokeRegisteredTool(registration, { ...ctx, input: { root: "site", items: [...items.slice(0, 5), { path: "../outside.png" }, ...items.slice(5)] } }) as BatchResult;
  assert.deepEqual({ batch: result.batch, total: result.total, succeeded: result.succeeded, failed: result.failed }, { batch: true, total: 12, succeeded: 11, failed: 1 });
  assert.deepEqual(result.results.map(item => item.index), Array.from({ length: 12 }, (_, index) => index));
  const failed = result.results[5]!;
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.match(failed.error, /path|escape|outside/i);
    assert.doesNotMatch(failed.error, /Schema for/);
  }
  const imported = result.results.filter(item => item.ok).map(item => (item.result as Result).media);
  assert.deepEqual(imported.map(media => media.title), items.map(item => item.title));
  assert.deepEqual(imported.map(media => media.alt), items.map(item => item.alt));
  assert.equal((await f.deps.mediaRepo.list({ workspaceId: "ws-local" })).length, 11);
  assert.equal(f.authorizeCalls.length, 12);
});

test("local import batches fifty images with distinct titles in input order", async (t) => {
  const f = await setup(t);
  fs.writeFileSync(path.join(f.rootPath, "photo.png"), PNG);
  const registration = applyBatchInputs({ registrations: [f.registration()] })[0]!;
  const items = Array.from({ length: LOCAL_IMPORT_MAX_ITEMS }, (_, index) => ({ path: "photo.png", title: `Photo ${index}` }));
  const result = await invokeRegisteredTool(registration, {
    input: { root: "site", items }, executionId: "exec-batch", principal: { id: "owner" }, run: { id: "run" }, signal: new AbortController().signal,
  }) as BatchResult;
  assert.equal(result.succeeded, LOCAL_IMPORT_MAX_ITEMS);
  assert.equal(result.failed, 0);
  assert.deepEqual(result.results.map(item => item.index), Array.from({ length: LOCAL_IMPORT_MAX_ITEMS }, (_, index) => index));
  assert.deepEqual(result.results.map(item => {
    assert.ok(item.ok);
    return (item.result as Result).media.title;
  }), items.map(item => item.title));
  assert.equal((await f.deps.mediaRepo.list({ workspaceId: "ws-local" })).length, LOCAL_IMPORT_MAX_ITEMS);
});

test("batching local imports cannot bypass each item's upload permission", async (t) => {
  const f = await setup(t, { allow: false });
  const registration = applyBatchInputs({ registrations: [f.registration()] })[0]!;
  const result = await invokeRegisteredTool(registration, { input: { root: "site", items: [{ path: "a.png" }, { path: "b.png" }] }, executionId: "exec", principal: { id: "owner" }, run: { id: "run" }, signal: new AbortController().signal }) as BatchResult;
  assert.deepEqual(result.results.map(item => item.ok), [false, false]);
  assert.equal(f.authorizeCalls.length, 2);
  assert.equal(f.resolutions(), 0);
  await f.noWrites();
});

test("local imports stamp the authenticated owner, ignoring caller attribution", async (t) => {
  const fixture = await setup(t);
  fs.writeFileSync(path.join(fixture.rootPath, "created-by.png"), PNG);
  const result = await fixture.run({ root: "site", path: "created-by.png", createdBy: "forged" });
  assert.equal((result.media as { createdBy?: string }).createdBy, "owner");
  const stored = await fixture.deps.mediaRepo.findById({ workspaceId: "ws-local", id: result.media.id });
  assert.ok(stored);
  assert.equal((stored as { createdBy?: string }).createdBy, "owner");
  assert.deepEqual(stored.source.provenance, { kind: 'upload', path: 'created-by.png' });
});

test("an omitted root resolver reads the booted site through the existing filesystem root owner", async (t) => {
  const f = await setup(t);
  delete f.deps.resolveRoots;
  fs.writeFileSync(path.join(f.rootPath, "site-photo.png"), PNG);
  const result = await f.run({ root: "site", path: "site-photo.png" });
  assert.equal(result.media.title, "site-photo");
  assert.equal(result.media.sourceUrl, "");
  const rows = await f.deps.mediaRepo.list({ workspaceId: "ws-local" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, result.media.id);
  const sha256 = createHash("sha256").update(PNG).digest("hex");
  assert.deepEqual(Buffer.from(await f.deps.blobStore.get({ storageKey: `ws/ws-local/blobs/${sha256.slice(0, 2)}/${sha256}` })), PNG);
  assert.equal(f.resolutions(), 0);
});

test("local content-type storage failures propagate without claiming a successful import", async (t) => {
  const f = await setup(t);
  fs.writeFileSync(path.join(f.rootPath, "photo.png"), PNG);
  const failure = new Error("content-type storage unavailable");
  f.deps.mediaContentTypeStore.set = async () => { throw failure; };
  await assert.rejects(f.run({ root: "site", path: "photo.png" }), error => error === failure);
  const rows = await f.deps.mediaRepo.list({ workspaceId: "ws-local" });
  assert.equal(rows.length, 1, "upload succeeded, so the metadata failure must not be reported as success");
  assert.deepEqual(await f.deps.mediaContentTypeStore.getMany({ workspaceId: "ws-local", sha256s: [rows[0].source.sha256] }), new Map());
});

test("catalog schema, domain registration and derived risk declare a permission-gated durable mutation", async (t) => {
  const definition = mediaImportAgentToolCatalog.find((entry) => entry.name === TOOL);
  assert.ok(definition, "media_import_local_file must be in media-import catalog");
  const f = await setup(t);
  assert.equal(definition.sideEffects, "mutates-durable-state");
  assert.deepEqual(definition.authorization, { permission: "media.upload" });
  const schema = definition.inputSchema as { additionalProperties: boolean; required: string[]; properties: Record<string, { enum?: string[] }> };
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["root", "path"]);
  assert.deepEqual(schema.properties.root.enum, FS_ROOT_IDS);
  // b-g5b added the searchable media description; its help text keeps the generation prompt out of it.
  assert.deepEqual(Object.keys(schema.properties).sort(), ["alt", "caption", "description", "path", "root", "title"]);
  assert.match((schema.properties.description as { description?: string }).description ?? "", /never the generation prompt/);
  assert.match(definition.description, /in the site folder or a folder selected by the user/);
  assert.ok(definition.description.includes(RECOVERY));
  assert.doesNotMatch(definition.description, /retry with root 'custom'/);
  assert.equal(f.registration().descriptor.readOnly, false);
  assert.equal(f.mediaImportDerivedRisk.get(TOOL), "mutates-durable-state");
  assert.equal(f.contributeMediaImportTools({ resolvePublicUrls: resolveMediaPublicUrls }, {}).domain, "media-import");
  assert.equal(TOVU_MAX_UPLOAD_BYTES, 50 * 1024 * 1024);
});

for (const [filename, bytes, contentType, publicUrl, defaultTitle] of [
  ["photo.mp4", PNG, "image/png", null, "photo"],
  ["hero.png", MP4, "video/mp4", "/m/summer-launch/original.mp4", "hero"],
] as const) {
  test(`imports ${contentType} by bytes, preserves metadata and blob bytes, and dedupes repeated imports`, async (t) => {
    const f = await setup(t);
    fs.writeFileSync(path.join(f.rootPath, filename), bytes);
    const putSpy = f.putSpy;
    const first = await f.run({ root: "custom", path: filename, title: "Summer launch", alt: "A summer scene", caption: "Launch video" });
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    assert.deepEqual(Object.keys(first), ["media"]);
    // Jini 0.7.5 media views carry provenance: a local import records the relative path it came from.
    assert.deepEqual(first.media, { id: "local-2", slug: "summer-launch", title: "Summer launch", alt: "A summer scene", caption: "Launch video", createdBy: "owner", credit: "", sha256, status: "active", version: 1, publicUrl: publicUrl === null ? null : `${publicUrl}?v=${sha256.slice(0, 12)}`, sourceUrl: "", source: { kind: "upload", path: filename } });
    assert.deepEqual(await f.deps.mediaContentTypeStore.getMany({ workspaceId: "ws-local", sha256s: [sha256] }), new Map([[sha256, contentType]]));
    const stored = await f.deps.blobStore.get({ storageKey: `ws/ws-local/blobs/${sha256.slice(0, 2)}/${sha256}` });
    assert.deepEqual(Buffer.from(stored), bytes);
    const second = await f.run({ root: "custom", path: filename });
    assert.equal(second.media.sha256, sha256);
    assert.equal(second.media.title, defaultTitle);
    assert.equal(putSpy.mock.callCount(), 1);
    assert.notEqual(second.media.id, first.media.id);
    assert.equal((await f.deps.mediaRepo.list({ workspaceId: "ws-local" })).length, 2);
    assert.equal(await f.deps.blobStore.exists({ storageKey: `ws/ws-local/blobs/${sha256.slice(0, 2)}/${sha256}` }), true);
    assert.deepEqual(f.authorizeCalls[0], { principalId: "owner", workspaceId: "ws-local", permission: "media.upload", entityType: "media" });
  });
}



for (const [relativePath, message] of [
  ["../outside.png", "path '../outside.png' resolves outside the allowed root"],
  [".env", "path '.env' matches a denied filename pattern and cannot be accessed"],
  ["content.db", "path 'content.db' matches a denied filename pattern and cannot be accessed"],
  ["secrets/photo.png", "path 'secrets/photo.png' contains a denied path segment ('secrets') and cannot be accessed"],
]) {
  test(`refuses ${relativePath} with the path reason and transfer recovery before reading`, async (t) => {
    const f = await setup(t);
    const target = path.join(f.rootPath, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, PNG);
    const readSpy = t.mock.method(fs, "createReadStream");
    const syncReadSpy = t.mock.method(fs, "readFileSync");
    await assert.rejects(() => f.run({ root: "site", path: relativePath }), rejection(`${message}. ${RECOVERY}`));
    assert.equal(readSpy.mock.callCount(), 0);
    assert.equal(syncReadSpy.mock.callCount(), 0);
    await f.noWrites();
  });
}

test("absolute paths and symlinks outside the root are refused with actionable transfer recovery", async (t) => {
  const f = await setup(t);
  const outside = path.join(f.parent, "outside.png");
  fs.writeFileSync(outside, PNG);
  fs.symlinkSync(outside, path.join(f.rootPath, "alias.png"));
  const readSpy = t.mock.method(fs, "createReadStream");
  await assert.rejects(() => f.run({ root: "site", path: outside }), rejection(`path '${outside}' must be relative to the root, not absolute. ${RECOVERY}`));
  await assert.rejects(() => f.run({ root: "site", path: "alias.png" }), rejection(`path 'alias.png' resolves outside the allowed root through a symbolic link. ${RECOVERY}`));
  const schema = mediaImportAgentToolCatalog.find((tool) => tool.name === TOOL)!.inputSchema as { properties: { path: { description: string } } };
  assert.ok(schema.properties.path.description.includes(RECOVERY));
  assert.equal(readSpy.mock.callCount(), 0);
  await f.noWrites();
});

for (const [format, text] of [["HTML", "<!DOCTYPE html><html></html>"], ["PDF", "%PDF-1.7\nnot a photo"]]) {
  test(`refuses ${format} renamed .png by the actual bytes without writes`, async (t) => {
    const f = await setup(t);
    fs.writeFileSync(path.join(f.rootPath, "fake.png"), text);
    const actualType = format === "HTML" ? "text/html" : "application/octet-stream";
    await assert.rejects(() => f.run({ root: "custom", path: "fake.png" }), rejection(`'fake.png' is not an importable file: its actual bytes are '${actualType}'. Only image/png, image/jpeg, image/gif, image/webp, image/avif, image/svg+xml, text/vtt, video/mp4, video/webm, video/quicktime, video/x-m4v can be imported (the file extension is deliberately ignored — the bytes decide).`));
    await f.noWrites();
  });
}

test("over-cap local file throws ToolInputError naming stat size and cap before reading", async (t) => {
  const f = await setup(t, { maxBytes: 32 });
  fs.writeFileSync(path.join(f.rootPath, "big.mp4"), Buffer.alloc(33));
  const readSpy = t.mock.method(fs, "createReadStream");
  await assert.rejects(() => f.run({ root: "custom", path: "big.mp4" }), rejection("file 'big.mp4' is 33 bytes and exceeds the 32-byte import limit"));
  assert.equal(readSpy.mock.callCount(), 0);
  await f.noWrites();
});

test("permission denial happens before root resolution, stat or reading", async (t) => {
  const f = await setup(t, { allow: false });
  const statSpy = t.mock.method(fs, "statSync");
  const readSpy = t.mock.method(fs, "createReadStream");
  await assert.rejects(() => f.run({ root: "custom", path: "photo.png" }), (error: unknown) => {
    assert.ok(error instanceof ForbiddenError);
    assert.equal(error.permission, "media.upload");
    assert.equal(error.message, "principal 'owner' is not authorized for 'media.upload' (no_grant)");
    return true;
  });
  assert.equal(f.resolutions(), 0);
  assert.equal(statSpy.mock.callCount(), 0);
  assert.equal(readSpy.mock.callCount(), 0);
  await f.noWrites();
});

test("unset custom root gives the shared site-root recovery guidance", async (t) => {
  const f = await setup(t, { unsetCustom: true });
  const statSpy = t.mock.method(fs, "statSync");
  await assert.rejects(() => f.run({ root: "custom", path: "photo.png" }), rejection(`no folder has been set for the 'custom' root yet — ask the operator to set one from the chat composer, then retry. ${RECOVERY}`));
  assert.equal(statSpy.mock.callCount(), 0);
  await f.noWrites();
});

test("arbitrary root directory strings cannot widen the sandbox", async (t) => {
  const f = await setup(t);
  await assert.rejects(() => f.run({ root: f.parent, path: "outside.png" }), rejection(`'${f.parent}' is not a recognized root — expected one of: repo, site, custom. ${RECOVERY}`));
  assert.equal(f.resolutions(), 0);
  await f.noWrites();
});


test("growing files are refused during streaming and persist nothing", async (t) => {
  const f = await setup(t, { maxBytes: 32 });
  const target = path.join(f.rootPath, "growing.mp4");
  fs.writeFileSync(target, MP4.subarray(0, 16));
  const original = fs.createReadStream;
  let stream: fs.ReadStream | undefined;
  t.mock.method(fs, "createReadStream", (...args: Parameters<typeof original>) => {
    fs.appendFileSync(target, Buffer.alloc(17));
    stream = original(...args);
    return stream;
  });
  await assert.rejects(() => f.run({ root: "custom", path: "growing.mp4" }), rejection("file 'growing.mp4' is at least 33 bytes and exceeds the 32-byte import limit"));
  assert.ok(stream);
  assert.equal(stream.destroyed, true);
  await f.noWrites();
});

test("a file removed after stat is a model-facing refusal and persists nothing", async (t) => {
  const f = await setup(t);
  const target = path.join(f.rootPath, "vanished.png");
  fs.writeFileSync(target, PNG);
  const original = fs.createReadStream;
  t.mock.method(fs, "createReadStream", (...args: Parameters<typeof original>) => {
    fs.unlinkSync(target);
    return original(...args);
  });
  const resolvedTarget = path.join(fs.realpathSync(f.rootPath), "vanished.png");
  await assert.rejects(() => f.run({ root: "custom", path: "vanished.png" }),
    rejection(`path 'vanished.png' could not be read: ENOENT: no such file or directory, open '${resolvedTarget}'`));
  await f.noWrites();
});


test("empty files are refused without writing media", async (t) => {
  const f = await setup(t);
  fs.writeFileSync(path.join(f.rootPath, "empty.png"), Buffer.alloc(0));
  await assert.rejects(() => f.run({ root: "site", path: "empty.png" }), rejection("file 'empty.png' is empty — there is nothing to import."));
  await f.noWrites();
});


test("the production cap accepts a binary import above the old 10 MiB upload cap", async (t) => {
  const f = await setup(t);
  const bytes = Buffer.alloc(10 * 1024 * 1024 + 1);
  MP4.copy(bytes);
  fs.writeFileSync(path.join(f.rootPath, "large.mp4"), bytes);
  const result = await f.run({ root: "site", path: "large.mp4" });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  assert.equal(result.media.sha256, sha256);
  const stored = await f.deps.blobStore.get({ storageKey: `ws/ws-local/blobs/${sha256.slice(0, 2)}/${sha256}` });
  assert.deepEqual(Buffer.from(stored), bytes);
});

test("the production 50 MiB cap rejects a sparse oversized non-video file before reading", async (t) => {
  const f = await setup(t);
  const target = path.join(f.rootPath, "huge.png");
  fs.writeFileSync(target, PNG);
  fs.truncateSync(target, 50 * 1024 * 1024 + 1);
  const readSpy = t.mock.method(fs, "createReadStream");
  await assert.rejects(() => f.run({ root: "custom", path: "huge.png" }), rejection("file 'huge.png' is 52428801 bytes and exceeds the 52428800-byte import limit"));
  assert.equal(readSpy.mock.callCount(), 0);
  await f.noWrites();
});

const SIXTY_MIB = 60 * 1024 * 1024;

test("a 60 MiB .mp4 passes the pre-read gate (video cap picked from the extension) and imports", async (t) => {
  const f = await setup(t);
  const target = path.join(f.rootPath, "clip.mp4");
  fs.writeFileSync(target, MP4);
  fs.truncateSync(target, SIXTY_MIB); // sparse: nothing is allocated on disk
  const result = await f.run({ root: "site", path: "clip.mp4" });
  assert.equal(result.media.status, "active");
  assert.equal((await f.deps.mediaRepo.list({ workspaceId: "ws-local" })).length, 1);
});

test("a 60 MiB .png is refused at the 50 MiB ceiling before reading", async (t) => {
  const f = await setup(t);
  const target = path.join(f.rootPath, "poster.png");
  fs.writeFileSync(target, PNG);
  fs.truncateSync(target, SIXTY_MIB);
  const readSpy = t.mock.method(fs, "createReadStream");
  await assert.rejects(() => f.run({ root: "custom", path: "poster.png" }), rejection(`file 'poster.png' is ${SIXTY_MIB} bytes and exceeds the 52428800-byte import limit`));
  assert.equal(readSpy.mock.callCount(), 0);
  await f.noWrites();
});

test("an image renamed .mp4 passes the pre-read gate but uploadMedia's sniffed-type cap still refuses it", async (t) => {
  const f = await setup(t);
  const target = path.join(f.rootPath, "sneaky.mp4");
  fs.writeFileSync(target, PNG);
  fs.truncateSync(target, SIXTY_MIB);
  const readSpy = t.mock.method(fs, "createReadStream");
  await assert.rejects(() => f.run({ root: "site", path: "sneaky.mp4" }), /50 MB/);
  assert.equal(readSpy.mock.callCount(), 1, "the file was read: the gate let it through, the sniffed type refused it");
  await f.noWrites();
});

for (const [relativePath, message] of [["missing.png", "file 'missing.png' does not exist"], [".", "path '.' is not a regular file"]]) {
  test(`local importer refuses ${relativePath} without a regular file`, async (t) => {
    const f = await setup(t);
    await assert.rejects(() => f.run({ root: "custom", path: relativePath }), rejection(message));
    await f.noWrites();
  });
}

test("an injected local cap cannot widen the production 50 MiB ceiling", async (t) => {
  const f = await setup(t, { maxBytes: 100 * 1024 * 1024 });
  const target = path.join(f.rootPath, "huge.png");
  fs.writeFileSync(target, PNG);
  fs.truncateSync(target, 50 * 1024 * 1024 + 1);
  const readSpy = t.mock.method(fs, "createReadStream");
  await assert.rejects(() => f.run({ root: "custom", path: "huge.png" }), rejection("file 'huge.png' is 52428801 bytes and exceeds the 52428800-byte import limit"));
  assert.equal(readSpy.mock.callCount(), 0);
  await f.noWrites();
});

test("site local import refuses repo and unpicked folders with picker recovery before reading canaries", async t => {
  const f = await setup(t);
  const hidden = 'OUTSIDE_CANARY_NAME.png';
  fs.writeFileSync(path.join(f.parent, 'payload.png'), Buffer.concat([PNG, Buffer.from('OUTSIDE_CANARY_CONTENT')]));
  fs.writeFileSync(path.join(f.parent, hidden), PNG);
  f.deps.resolveRoots = () => ({ repo: f.parent, custom: undefined, site: f.rootPath });
  const reads = t.mock.method(fs, 'createReadStream');
  for (const root of ['repo', 'custom']) {
    await assert.rejects(() => f.run({ root, path: 'payload.png' }), error => {
      assert.ok(error instanceof ToolInputError);
      const reason = error.message.split("Schema for")[0]!;
      assert.ok(reason.includes(RECOVERY), "refusals must explain the owner-controlled picker and attachment recovery");
      assert.doesNotMatch(reason, /retry with root 'custom'/);
      assert.doesNotMatch(error.message, /OUTSIDE_CANARY_CONTENT|OUTSIDE_CANARY_NAME/);
      return true;
    });
  }
  fs.symlinkSync(f.parent, path.join(f.rootPath, 'outside-link'));
  await assert.rejects(() => f.run({ root: 'site', path: 'outside-link/payload.png' }));
  assert.equal(reads.mock.callCount(), 0);
  await f.noWrites();
});
