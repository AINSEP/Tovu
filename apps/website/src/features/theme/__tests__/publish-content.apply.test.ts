/**
 * @file S19 / `publish-files-plan-2026-09-24.md` §6 S-F4 — the DESTINATION half of `theme-files`:
 * `inspect`, `seedHash`, `precheck` and `apply` (stage, verify, swap, keep previous copies, roll back).
 *
 * Every test runs against real temp directories: a SOURCE themes dir packed by the real `pack()`
 * walker, and a DESTINATION themes dir standing in for a peer site. Bytes reach the destination the
 * way the real transport delivers them: into its blob store under `computeBlobStorageKey`.
 */
import { buildPublishContentCatalog } from "#src/features/publish-content/type-registry";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, type PathLike } from "node:fs";
import fsPromises, { chmod, stat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";

import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import { InMemoryVersionedMediaRepo } from "@jini-ai/cms/media";
import { InMemoryBlobStore, InMemoryAssetBlobRepo, type AssetBlobRecord } from "@jini-ai/cms/media";
import { InMemoryMediaContentTypeStore } from "@jini-ai/cms/media/site/content-type-store";
import { PublishContentApplyRowError } from "@jini-ai/cms/publish/transfer";
import { createFileBlobIndex } from "@jini-ai/cms/publish/transfer";
import { CONTENT_HASH_VERSION, contentHash } from "@jini-ai/cms/publish/content/content-hash";
import { planImport } from "@jini-ai/cms/publish/content/planner";
import { entityKey } from "@jini-ai/cms/publish/content/plan-rows";
import { PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION } from "@jini-ai/cms/publish/transfer";
import { registerPublishContentContributor, resetPublishContentContributorsForTests, type PublishContentDeps } from "#src/features/publish-content/type-registry";
import type { PackedEntity } from "@jini-ai/cms/publish/transfer";

import { contributeThemeFilesPublish, packThemeFilesEntities } from "../publish-content.js";
import { discoverAllBuiltInThemes, rescanThemes } from "../theme-discovery.js";
import { renderStaticPartial } from "../static-render.js";

const WORKSPACE_ID = "11111111-1111-1111-1111-111111111111";
const OPERATOR_ID = "operator-1";
const LINK_REASON = "live's themes folder contains a link; nothing was written";

const tempDirs: string[] = [];
afterEach(async () => {
  resetPublishContentContributorsForTests();
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A fresh temp dir, realpath'd so macOS's `/var -> /private/var` link never trips the link check. */
async function tempDir(label: string): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), `theme-s19-${label}-`)));
  tempDirs.push(dir);
  return dir;
}

async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, text);
  }
}

/** Every file under `dir` as `{relPath: text}` — what "the file on disk matches" compares. */
async function readTree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function recurse(abs: string, rel: string): Promise<void> {
    for (const entry of await readdir(abs, { withFileTypes: true })) {
      const childAbs = path.join(abs, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await recurse(childAbs, childRel);
      else out[childRel] = await readFile(childAbs, "utf8");
    }
  }
  await recurse(dir, "");
  return out;
}

async function exists(p: string): Promise<boolean> {
  try {
    await readdir(p);
    return true;
  } catch {
    return false;
  }
}

const SOURCE_BASIC = {
  "theme.json": '{"id":"basic","name":"Basic"}',
  "render/partials/nav.html": "<nav>new header</nav>",
  "css/theme.css": "header { color: teal; }",
};
const ORIGINAL_BASIC = {
  "theme.json": '{"id":"basic","name":"Basic"}',
  "render/partials/nav.html": "<nav>original header</nav>",
  "css/theme.css": "header { color: black; }",
};

interface Fixture {
  readonly sourceThemes: string;
  readonly destThemes: string;
  readonly blobStore: InMemoryBlobStore;
  readonly changeSets: InMemoryChangeSetRepo;
  readonly deps: PublishContentDeps;
}

async function makeFixture(options: { sourceFiles?: Record<string, string>; destFiles?: Record<string, string> | null } = {}): Promise<Fixture> {
  const sourceThemes = await tempDir("src");
  const destThemes = await tempDir("dest");
  await writeTree(path.join(sourceThemes, "static/basic"), options.sourceFiles ?? SOURCE_BASIC);
  await writeTree(path.join(destThemes, "__original-themes__/static/basic"), ORIGINAL_BASIC);
  if (options.destFiles !== null) await writeTree(path.join(destThemes, "static/basic"), options.destFiles ?? ORIGINAL_BASIC);
  const blobStore = new InMemoryBlobStore();
  const outbox = new InMemoryOutbox();
  const changeSets = new InMemoryChangeSetRepo([], [], outbox);
  let n = 0;
  const deps: PublishContentDeps = {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs: () => Date.parse("2026-09-24T12:00:00.000Z") },
    idGen: { newId: () => `generated-id-${++n}` },
    outbox,
    changeSets,
    authorize: async () => ({ allowed: true, reason: "test-always-allow" }),
    mutationActor: { id: OPERATOR_ID, kind: "user" },
    ports: {
      // `blobStore` lives on `ports.media` — theme's own port has no store of its own; see
      // `theme/publish-content.ts`'s comment above `buildHandler`.
      media: { repo: new InMemoryVersionedMediaRepo({}), assetBlobRepo: new InMemoryAssetBlobRepo({}), blobStore, contentTypeStore: new InMemoryMediaContentTypeStore() },
      "theme-files": { themesDir: destThemes },
    },
  };
  return { sourceThemes, destThemes, blobStore, changeSets, deps };
}

/** Packs the source's `static/basic` and puts every file's bytes where the blob PUT leg would. */
async function packAndStage(fixture: Fixture, options: { skipSha?: string } = {}): Promise<PackedEntity> {
  const fileBlobIndex = createFileBlobIndex();
  const { entities } = await packThemeFilesEntities({ themesDir: fixture.sourceThemes, fileBlobIndex });
  const entity = entities.find((e) => e.id === "static/basic");
  assert.ok(entity, "the source basic theme must pack");
  for (const sha256 of entity.requiredBlobs ?? []) {
    if (sha256 === options.skipSha) continue;
    const indexed = fileBlobIndex.get({ sha256 });
    assert.ok(indexed, "every transported digest must be indexed");
    const bytes = await readFile(indexed.absPath);
    await fixture.blobStore.putIfAbsent({ workspaceId: WORKSPACE_ID, sha256, bytes });
  }
  return entity;
}

function handlerFor(deps: PublishContentDeps) {
  return contributeThemeFilesPublish().build(deps);
}

/** Re-hashes an entity whose state a test edited, so the hash check is not what refuses it. */
function rehash(entity: PackedEntity, state: Record<string, unknown>): PackedEntity {
  return { ...entity, state, contentHash: contentHash({ entityType: "theme-files", state }) };
}

// ---------------------------------------------------------------------------
// inspect / seedHash
// ---------------------------------------------------------------------------

test("inspect() is null when the destination has no such tree", async () => {
  const fixture = await makeFixture({ destFiles: null });
  assert.equal(await handlerFor(fixture.deps).inspect({ id: "static/basic" }), null);
});

test("inspect() hashes the destination tree with the same state builder as pack(), version 0", async () => {
  const fixture = await makeFixture({ destFiles: SOURCE_BASIC });
  const entity = await packAndStage(fixture);
  assert.deepEqual(await handlerFor(fixture.deps).inspect({ id: "static/basic" }), { version: 0, hash: entity.contentHash });
});

test("inspect() refuses a malformed id instead of reading outside the themes folder", async () => {
  const fixture = await makeFixture();
  assert.equal(await handlerFor(fixture.deps).inspect({ id: "../static/basic" }), null);
});

test("seedHash() is the hash of the destination's own __original-themes__ copy", async () => {
  const fixture = await makeFixture();
  const handler = handlerFor(fixture.deps);
  const destination = await handler.inspect({ id: "static/basic" });
  assert.ok(destination);
  assert.equal(await handler.seedHash?.({ id: "static/basic" }), destination.hash);
});

test("seedHash() is null when the destination has no original for the tree", async () => {
  const fixture = await makeFixture();
  assert.equal(await handlerFor(fixture.deps).seedHash?.({ id: "static/other" }), null);
});

// ---------------------------------------------------------------------------
// precheck
// ---------------------------------------------------------------------------

test("precheck() passes a clean tree", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  assert.equal(await handlerFor(fixture.deps).precheck({ entity }), null);
});

test("precheck() blocks a '../x' path in the state with the exact reason", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const files = [...(entity.state.files as Array<Record<string, unknown>>), { path: "../x", sha256: "0".repeat(64), size: 1, mode: 0o644 }];
  const reason = await handlerFor(fixture.deps).precheck({ entity: rehash(entity, { ...entity.state, files }) });
  assert.equal(reason, `Theme: static/basic was not published: "../x" contains a '..' segment, which is never allowed`);
});

// An OS junk name is skipped by the SOURCE walker, never by the destination's policy check: `apply()`
// stages every incoming file, so a check that ignored `._x` would let it skip the '..' guard and be
// written outside the staging folder.
test("precheck() blocks a '..' path even when its file name looks like OS junk", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const files = [...(entity.state.files as Array<Record<string, unknown>>), { path: "../escape/._x.png", sha256: "0".repeat(64), size: 1, mode: 0o644 }];
  const reason = await handlerFor(fixture.deps).precheck({ entity: rehash(entity, { ...entity.state, files }) });
  assert.equal(reason, `Theme: static/basic was not published: "../escape/._x.png" contains a '..' segment, which is never allowed`);
});

test("precheck() blocks an incoming OS junk file instead of staging it unchecked", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const files = [...(entity.state.files as Array<Record<string, unknown>>), { path: ".DS_Store", sha256: "0".repeat(64), size: 1, mode: 0o644 }];
  const reason = await handlerFor(fixture.deps).precheck({ entity: rehash(entity, { ...entity.state, files }) });
  assert.equal(reason, `Theme: static/basic was not published: ".DS_Store" is a system file that is never published`);
});

test("precheck() blocks a state whose treeKey does not match the entity id", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const reason = await handlerFor(fixture.deps).precheck({ entity: rehash(entity, { ...entity.state, treeKey: "static/other" }) });
  assert.equal(reason, "Theme: static/basic was not published: its file list does not describe 'static/basic'");
});

test("precheck() re-runs the secret scan on the destination against the staged bytes", async () => {
  const fixture = await makeFixture({ sourceFiles: SOURCE_BASIC });
  const entity = await packAndStage(fixture);
  // Swap one staged blob's bytes for a key-bearing file under a sha the state now claims.
  const leaked = new TextEncoder().encode(`a { content: "${("s" + "k-ant-") + "a".repeat(95)}"; }`);
  const sha256 = createHash("sha256").update(leaked).digest("hex");
  await fixture.blobStore.putIfAbsent({ workspaceId: WORKSPACE_ID, sha256, bytes: leaked });
  const files = (entity.state.files as Array<Record<string, unknown>>).map((f) => (f.path === "css/theme.css" ? { ...f, sha256, size: leaked.length } : f));
  const reason = await handlerFor(fixture.deps).precheck({ entity: rehash(entity, { ...entity.state, files }) });
  assert.ok(typeof reason === "string");
  assert.match(reason, /^Theme: static\/basic was not published: "css\/theme\.css" looks like it holds a key/);
});

test("precheck() blocks when the destination's static/ tier folder is a symlink", async () => {
  const fixture = await makeFixture({ destFiles: null });
  const elsewhere = await tempDir("elsewhere");
  await symlink(elsewhere, path.join(fixture.destThemes, "static"));
  const entity = await packAndStage(fixture);
  assert.equal(await handlerFor(fixture.deps).precheck({ entity }), LINK_REASON);
});

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

test("apply() creates a tree the destination did not have, and leaves no staging behind", async () => {
  const fixture = await makeFixture({ destFiles: null });
  const entity = await packAndStage(fixture);
  const result = await handlerFor(fixture.deps).apply({ entity, expectedVersion: undefined, principalId: OPERATOR_ID, idempotencyKey: "key-create" });
  assert.ok(result.changeSetId);
  assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), SOURCE_BASIC);
  assert.deepEqual(await readdir(path.join(fixture.destThemes, ".publish-staging")), []);
});

test("apply() replaces an existing tree and keeps the old one under .publish-previous", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  await handlerFor(fixture.deps).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "key-replace" });
  assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), SOURCE_BASIC);
  const previousKeys = await readdir(path.join(fixture.destThemes, ".publish-previous"));
  assert.equal(previousKeys.length, 1);
  assert.deepEqual(await readTree(path.join(fixture.destThemes, ".publish-previous", previousKeys[0], "static/basic")), ORIGINAL_BASIC);
});

test("apply() keeps only the last 2 previous copies of a tree", async () => {
  const fixture = await makeFixture();
  for (let i = 0; i < 4; i += 1) {
    await writeFile(path.join(fixture.sourceThemes, "static/basic/css/theme.css"), `header { order: ${i}; }`);
    const entity = await packAndStage(fixture);
    await handlerFor(fixture.deps).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: `key-${i}` });
  }
  const kept = await readdir(path.join(fixture.destThemes, ".publish-previous"));
  assert.equal(kept.length, 2);
  const css = await Promise.all(kept.map((k) => readFile(path.join(fixture.destThemes, ".publish-previous", k, "static/basic/css/theme.css"), "utf8")));
  assert.deepEqual(css.sort(), ["header { order: 1; }", "header { order: 2; }"]);
});

test("a blob that never reached this site is refused before staging writes anything", async () => {
  const fixture = await makeFixture();
  const { entities } = await packThemeFilesEntities({ themesDir: fixture.sourceThemes });
  const missingSha = (entities[0].state.files as Array<{ path: string; sha256: string }>).find((f) => f.path === "theme.json")!.sha256;
  const entity = await packAndStage(fixture, { skipSha: missingSha });
  await assert.rejects(
    handlerFor(fixture.deps).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "key-never-arrived" }),
    (error: unknown) => error instanceof PublishContentApplyRowError && error.rowOutcome === "blocked" && /^Theme: static\/basic was not published: .*"theme\.json"/.test(error.message)
  );
  assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), ORIGINAL_BASIC);
  assert.equal(existsSync(path.join(fixture.destThemes, ".publish-staging", createHash("sha256").update("key-never-arrived").digest("hex").slice(0, 32))), false);
});

test("a mid-write failure (a missing blob) leaves the old tree serving and no staging dir", async (t) => {
  const fixture = await makeFixture();
  const { entities } = await packThemeFilesEntities({ themesDir: fixture.sourceThemes });
  const missingSha = (entities[0].state.files as Array<{ path: string; sha256: string }>).find((f) => f.path === "theme.json")!.sha256;
  // why: the precheck now reads every small file's bytes for the secret scan, so a blob that never
  // arrived is refused before staging. To still reach a MID-WRITE failure, the blob is present for the
  // precheck and vanishes once staging has begun (keyed on the staging dir, not a call count).
  const entity = await packAndStage(fixture);
  const originalExists = fixture.blobStore.exists.bind(fixture.blobStore);
  const stagingDir = path.join(fixture.destThemes, ".publish-staging", createHash("sha256").update("key-missing").digest("hex").slice(0, 32));
  let stagedBeforeFailure: Record<string, string> | undefined;
  t.mock.method(fixture.blobStore, "exists", async (required: { storageKey: string }) => {
    if (!required.storageKey.includes(missingSha) || !existsSync(stagingDir)) return originalExists(required);
    stagedBeforeFailure = await readTree(stagingDir);
    return false;
  });
  await assert.rejects(
    handlerFor({ ...fixture.deps, clock: { nowMs: () => Date.parse("2026-09-24T12:00:00.000Z") } }).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "key-missing" }),
    (error: unknown) =>
      error instanceof PublishContentApplyRowError &&
      error.rowOutcome === "blocked" &&
      error.message === `Theme: static/basic was not published: the bytes for "theme.json" never reached this site`
  );
  assert.deepEqual(stagedBeforeFailure, {
    "css/theme.css": SOURCE_BASIC["css/theme.css"],
    "render/partials/nav.html": SOURCE_BASIC["render/partials/nav.html"],
  });
  assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), ORIGINAL_BASIC);
  assert.deepEqual(await readdir(path.join(fixture.destThemes, ".publish-staging")), []);
  assert.equal(await exists(path.join(fixture.destThemes, ".publish-previous")), false);
});

test("apply() refuses a symlinked static/ with the exact reason and writes nothing", async () => {
  const fixture = await makeFixture({ destFiles: null });
  const elsewhere = await tempDir("elsewhere");
  await symlink(elsewhere, path.join(fixture.destThemes, "static"));
  const entity = await packAndStage(fixture);
  await assert.rejects(
    handlerFor(fixture.deps).apply({ entity, expectedVersion: undefined, principalId: OPERATOR_ID, idempotencyKey: "key-link" }),
    (error: unknown) => error instanceof PublishContentApplyRowError && error.rowOutcome === "blocked" && error.message === LINK_REASON
  );
  assert.deepEqual(await readdir(elsewhere), []);
});

test("rollback (change-set record fails after the swap) restores the old tree", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  fixture.changeSets.insert = async () => {
    throw new Error("change-set store is down");
  };
  await assert.rejects(
    handlerFor(fixture.deps).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "key-rollback" }),
    /change-set store is down/
  );
  assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), ORIGINAL_BASIC);
});

test("rollback of a CREATE removes the tree it added", async () => {
  const fixture = await makeFixture({ destFiles: null });
  const entity = await packAndStage(fixture);
  fixture.changeSets.insert = async () => {
    throw new Error("change-set store is down");
  };
  await assert.rejects(
    handlerFor(fixture.deps).apply({ entity, expectedVersion: undefined, principalId: OPERATOR_ID, idempotencyKey: "key-rollback-create" }),
    /change-set store is down/
  );
  assert.equal(await exists(path.join(fixture.destThemes, "static/basic")), false);
});

test("discovery never lists .publish-staging or .publish-previous as themes", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  await handlerFor(fixture.deps).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "key-discover" });
  await mkdir(path.join(fixture.destThemes, ".publish-staging", "leftover"), { recursive: true });
  const ids = discoverAllBuiltInThemes({ dir: fixture.destThemes, source: "site" }).map((t) => t.manifest.id);
  assert.deepEqual(ids, ["basic"]);
});

// ---------------------------------------------------------------------------
// End-to-end local round trip: pack -> plan -> apply on a fake peer site dir
// ---------------------------------------------------------------------------

function planDeps(fixture: Fixture, forced?: ReadonlySet<string>) {
  return {
    catalog: { build: buildPublishContentCatalog }, publishContentDeps: fixture.deps,
    getBaseline: async () => null,
    hasBlob: async () => true,
    ...(forced ? { forcedEntityKeys: forced } : {}),
  };
}

function bundleOf(entity: PackedEntity) {
  return { artifactFormatVersion: PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION, hashVersion: CONTENT_HASH_VERSION, entities: [entity] };
}

test("round trip: a destination still equal to its original plans 'applied', and apply lands the source files", async () => {
  const fixture = await makeFixture();
  registerPublishContentContributor({ contributor: contributeThemeFilesPublish() });
  const entity = await packAndStage(fixture);

  const report = await planImport({ bundle: bundleOf(entity), deps: planDeps(fixture) });
  assert.deepEqual(report.rows, [
    // Named by its theme.json `name` (`PackedEntity.displayLabel`), not the tree key.
    { entityType: "theme-files", entityId: "static/basic", entityLabel: "Basic", destinationVersion: 0, outcome: "applied", writes: true, reason: null, canOverwrite: false, retires: null },
  ]);

  await handlerFor(fixture.deps).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "key-rt" });
  assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), SOURCE_BASIC);
  const replanned = await planImport({ bundle: bundleOf(entity), deps: planDeps(fixture) });
  assert.equal(replanned.rows[0].outcome, "unchanged");
});

test("round trip: a theme edited on live plans 'conflict' offered as an overwrite; forcing it replaces the tree and keeps .publish-previous", async () => {
  const edited = { ...ORIGINAL_BASIC, "render/partials/nav.html": "<nav>edited on live</nav>" };
  const fixture = await makeFixture({ destFiles: edited });
  registerPublishContentContributor({ contributor: contributeThemeFilesPublish() });
  const entity = await packAndStage(fixture);

  const report = await planImport({ bundle: bundleOf(entity), deps: planDeps(fixture) });
  assert.equal(report.rows[0].outcome, "conflict");
  assert.equal(report.rows[0].writes, false);
  assert.equal(report.rows[0].canOverwrite, true);
  assert.equal(report.rows[0].reason, "no prior sync baseline for theme-files 'static/basic' with this peer — the destination already holds different content");

  const forcedReport = await planImport({ bundle: bundleOf(entity), deps: planDeps(fixture, new Set([entityKey({ entityType: "theme-files", entityId: "static/basic" })])) });
  assert.equal(forcedReport.rows[0].outcome, "forced");
  assert.equal(forcedReport.rows[0].writes, true);

  await handlerFor(fixture.deps).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "key-forced" });
  assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), SOURCE_BASIC);
  const [previousKey] = await readdir(path.join(fixture.destThemes, ".publish-previous"));
  assert.deepEqual(await readTree(path.join(fixture.destThemes, ".publish-previous", previousKey, "static/basic")), edited);
});

// ---------------------------------------------------------------------------
// in-memory theme refresh (2026-09-24 live bug: assets updated, rendered header stayed old)
// ---------------------------------------------------------------------------

/** Use the production refresh adapter and renderer over the live, shared discovery array. */
async function recordReloads(fixture: Fixture): Promise<string[]> {
  const manifest = JSON.stringify({ apiVersion: 2, id: "basic", name: "Basic", version: "1.0.0", tier: "static",
    description: "Refresh fixture", license: { spdx: "MIT" }, slots: { nav: { source: "nav.html" } } });
  for (const root of [fixture.sourceThemes, fixture.destThemes]) {
    await writeTree(path.join(root, "static/basic"), { "theme.json": manifest, "tokens.json": "{}", "render/pages/index.html": "<html><body>Home</body></html>" });
  }
  const themes = discoverAllBuiltInThemes({ dir: fixture.destThemes, source: "site" });
  const sharedThemes = themes;
  const render = () => {
    const theme = themes.find(theme => theme.manifest.id === "basic");
    assert.ok(theme);
    assert.equal(theme.status, "valid", JSON.stringify(theme.errors));
    const html = renderStaticPartial({ theme, partialId: "nav" });
    assert.ok(html);
    return html;
  };
  assert.match(render(), /<nav>original header<\/nav>/);
  const seen: string[] = [];
  (fixture.deps.ports["theme-files"] as { onReplaced?: () => Promise<void> }).onReplaced = async () => {
    rescanThemes({ themes, dir: fixture.destThemes });
    assert.equal(themes, sharedThemes);
    seen.push(render());
  };
  return seen;
}

test("apply() refreshes the running site's theme cache so new partials render", async () => {
  const fixture = await makeFixture();
  const seen = await recordReloads(fixture);
  const entity = await packAndStage(fixture);
  await handlerFor({ ...fixture.deps, clock: { nowMs: () => Date.parse("2026-09-24T12:00:00.000Z") } }).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "key-reload" });
  assert.equal(seen.length, 1);
  assert.match(seen[0], /<nav>new header<\/nav>/);
  assert.doesNotMatch(seen[0], /original header/);
});

test("the publish gateway's actor reaches the domain writer", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  await handlerFor({ ...fixture.deps, mutationActor: { id: OPERATOR_ID, kind: "agent" } })
    .apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "key-agent-actor" });
  const [recorded] = await fixture.changeSets.listByWorkspace({ workspaceId: WORKSPACE_ID });
  assert.deepEqual([recorded?.actorId, recorded?.actor], [OPERATOR_ID, { id: OPERATOR_ID, kind: "agent" }]);
});

test("an apply with no run actor refuses before any theme write", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const { mutationActor: _runActor, ...unattributed } = fixture.deps;
  await assert.rejects(handlerFor(unattributed).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "key-no-actor" }),
    (error: Error) => error.name === "MissingMutationActorError");
  assert.deepEqual(await fixture.changeSets.listByWorkspace({ workspaceId: WORKSPACE_ID }), []);
  assert.equal(await readFile(path.join(fixture.destThemes, "static/basic", Object.keys(ORIGINAL_BASIC)[0]!), "utf8"), Object.values(ORIGINAL_BASIC)[0]);
});

test("rollback refreshes the running site's cache so restored partials render", async () => {
  const fixture = await makeFixture();
  const seen = await recordReloads(fixture);
  const entity = await packAndStage(fixture);
  fixture.changeSets.insert = async () => { throw new Error("change-set store is down"); };
  await assert.rejects(
    handlerFor({ ...fixture.deps, clock: { nowMs: () => Date.parse("2026-09-24T12:00:00.000Z") } }).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "key-reload-rollback" }),
    /change-set store is down/
  );
  assert.equal(seen.length, 2);
  assert.match(seen[0], /<nav>new header<\/nav>/);
  assert.match(seen[1], /<nav>original header<\/nav>/);
  assert.doesNotMatch(seen[1], /new header/);
});

for (const kind of ["checksum", "tree hash"] as const) {
  test(`apply rejects a wrong ${kind} without replacing the serving tree`, async (t) => {
    const fixture = await makeFixture();
    const packed = await packAndStage(fixture);
    if (kind === "checksum") {
      const sha = (packed.state.files as Array<{ path: string; sha256: string }>).find(file => file.path === "css/theme.css")!.sha256;
      const get = fixture.blobStore.get.bind(fixture.blobStore);
      t.mock.method(fixture.blobStore, "get", async (required: { storageKey: string }) => required.storageKey.includes(sha)
        ? new TextEncoder().encode("corrupt bytes") : get(required));
    }
    const entity = kind === "tree hash" ? { ...packed, contentHash: "0".repeat(64) } : packed;
    await assert.rejects(handlerFor({ ...fixture.deps, clock: { nowMs: () => Date.parse("2026-09-24T12:00:00.000Z") } }).apply({
      entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: `bad-${kind}`,
    }), error => error instanceof PublishContentApplyRowError && error.rowOutcome === "blocked" && error.message ===
      (kind === "checksum" ? 'Theme: static/basic was not published: the bytes for "css/theme.css" do not match their checksum'
        : "Theme: static/basic was not published: the copy written on this site does not match what was sent"));
    assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), ORIGINAL_BASIC);
    assert.deepEqual(await readdir(path.join(fixture.destThemes, ".publish-staging")), []);
    assert.equal(await exists(path.join(fixture.destThemes, ".publish-previous")), false);
  });
}

test("a failed staging-to-live rename restores the tree moved by the first rename", async (t) => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const target = path.join(fixture.destThemes, "static/basic");
  const originalRename = fsPromises.rename;
  const moves: Array<[string, string]> = [];
  let previousAtFailure: Record<string, string> | undefined;
  const mock = t.mock.method(fsPromises, "rename", async (from: PathLike, to: PathLike) => {
    moves.push([String(from), String(to)]);
    if (String(from).includes("/.publish-staging/") && String(to) === target) {
      previousAtFailure = await readTree(moves[0][1]);
      throw new Error("second rename canary");
    }
    return originalRename(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  await assert.rejects(handlerFor({ ...fixture.deps, clock: { nowMs: () => Date.parse("2026-09-24T12:00:00.000Z") } }).apply({
    entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "second-rename",
  }), /second rename canary/);
  assert.deepEqual(previousAtFailure, ORIGINAL_BASIC);
  assert.equal(moves.length, 3);
  assert.equal(moves[0][0], target);
  assert.deepEqual(moves[2], [moves[0][1], target]);
  assert.deepEqual(await readTree(target), ORIGINAL_BASIC);
  assert.deepEqual(await readdir(path.join(fixture.destThemes, ".publish-staging")), []);
});

test("apply normalizes executable modes and restores bits masked by the process umask", async () => {
  const fixture = await makeFixture({ destFiles: null });
  const rel = "render/partials/nav.html";
  await chmod(path.join(fixture.sourceThemes, "static/basic", rel), 0o700);
  const entity = await packAndStage(fixture);
  assert.equal((entity.state.files as Array<{ path: string; mode: number }>).find(file => file.path === rel)!.mode, 0o755);
  const oldUmask = process.umask(0o077);
  try {
    await handlerFor({ ...fixture.deps, clock: { nowMs: () => Date.parse("2026-09-24T12:00:00.000Z") } }).apply({
      entity, expectedVersion: undefined, principalId: OPERATOR_ID, idempotencyKey: "mode",
    });
    assert.equal((await stat(path.join(fixture.destThemes, "static/basic", rel))).mode & 0o777, 0o755);
    assert.equal((await stat(path.join(fixture.destThemes, "static/basic/css/theme.css"))).mode & 0o777, 0o644);
  } finally { process.umask(oldUmask); }
});

// ---------------------------------------------------------------------------
// Boundary pins: destination branches (behaviour pinned before the S-F4 complexity split)
// ---------------------------------------------------------------------------

/** Replaces one `node:fs/promises` export for this test; the module under test reads the live binding. */
function mockFs<K extends "lstat" | "realpath" | "rm" | "rmdir">(t: { mock: { method: typeof test.mock.method }; after: (fn: () => void) => void }, name: K, impl: (typeof fsPromises)[K]): void {
  const mock = t.mock.method(fsPromises, name, impl);
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}
const eio = (p: string) => Object.assign(new Error(`EIO: ${p}`), { code: "EIO" });
const blockedWith = (message: string) => (error: unknown) =>
  error instanceof PublishContentApplyRowError && error.rowOutcome === "blocked" && error.message === message;
const NOT_DESCRIBED = "Theme: static/basic was not published: its file list does not describe 'static/basic'";

test("inspect() and seedHash() resolve only two-segment ids in a published tier with a valid theme id", async () => {
  const fixture = await makeFixture();
  const handler = handlerFor(fixture.deps);
  for (const id of ["static/basic/extra", "handlebars/basic", "static/Bad_Name"]) {
    assert.equal(await handler.inspect({ id }), null, id);
    assert.equal(await handler.seedHash?.({ id }), null, id);
  }
});

test("inspect() is null when the tree path is a file, and fails when its tier path is a file", async () => {
  const fixture = await makeFixture({ destFiles: null });
  await mkdir(path.join(fixture.destThemes, "static"));
  await writeFile(path.join(fixture.destThemes, "static/basic"), "a file");
  assert.equal(await handlerFor(fixture.deps).inspect({ id: "static/basic" }), null);
  await rm(path.join(fixture.destThemes, "static"), { recursive: true });
  await writeFile(path.join(fixture.destThemes, "static"), "a file");
  await assert.rejects(handlerFor(fixture.deps).inspect({ id: "static/basic" }), { code: "ENOTDIR" });
});

test("without a theme-files port every destination read is empty and precheck says why", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const { "theme-files": _omitted, ...ports } = fixture.deps.ports;
  const handler = handlerFor({ ...fixture.deps, ports });
  assert.equal(await handler.inspect({ id: "static/basic" }), null);
  assert.equal(await handler.seedHash?.({ id: "static/basic" }), null);
  assert.deepEqual(await handler.listSkipped?.(), []);
  const packed: PackedEntity[] = [];
  for await (const e of handler.pack()) packed.push(e);
  assert.deepEqual(packed, []);
  assert.equal(await handler.precheck({ entity }), "Theme: static/basic was not published: this site has no themes folder");
});

test("precheck() refuses an id that is not a theme tree address", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  assert.equal(await handlerFor(fixture.deps).precheck({ entity: { ...entity, id: "static/a/b" } }), "Theme: static/a/b was not published: 'static/a/b' is not a valid theme tree address");
});

test("precheck() refuses every malformed state file list with the same reason", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const good = { path: "a.css", sha256: "0".repeat(64), size: 1, mode: 0o644 };
  const handler = handlerFor(fixture.deps);
  for (const state of [
    { ...entity.state, kind: "raw-file" },
    { ...entity.state, files: "not-a-list" },
    ...[null, { ...good, path: 1 }, { ...good, sha256: 1 }, { ...good, sha256: "A".repeat(64) }, { ...good, size: "1" }, { ...good, mode: "644" }]
      .map((file) => ({ ...entity.state, files: [file] })),
  ]) assert.equal(await handler.precheck({ entity: rehash(entity, state) }), NOT_DESCRIBED, JSON.stringify(state));
});

test("precheck() treats a themes folder that does not exist yet as link-free", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const themesDir = path.join(fixture.destThemes, "not-yet");
  const ports = { ...fixture.deps.ports, "theme-files": { themesDir } };
  assert.equal(await handlerFor({ ...fixture.deps, ports }).precheck({ entity }), null);
});

test("precheck() fails when the themes folder cannot be resolved for a reason other than absence", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const blocker = path.join(fixture.destThemes, "a-file");
  await writeFile(blocker, "x");
  const ports = { ...fixture.deps.ports, "theme-files": { themesDir: path.join(blocker, "themes") } };
  await assert.rejects(handlerFor({ ...fixture.deps, ports }).precheck({ entity }), { code: "ENOTDIR" });
});

test("precheck() refuses a themes folder that is itself a symlink", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const linked = path.join(await tempDir("linkroot"), "themes");
  await symlink(fixture.destThemes, linked);
  const ports = { ...fixture.deps.ports, "theme-files": { themesDir: linked } };
  assert.equal(await handlerFor({ ...fixture.deps, ports }).precheck({ entity }), LINK_REASON);
});

test("precheck() fails on an unexpected lstat error and refuses a tier folder on another device", async (t) => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const realLstat = fsPromises.lstat;
  const tierDir = path.join(fixture.destThemes, "static");
  let mode: "eio" | "dev" = "eio";
  mockFs(t, "lstat", (async (p: string) => {
    if (p !== tierDir) return realLstat(p);
    if (mode === "eio") throw eio(p);
    const info = await realLstat(p);
    info.dev += 1;
    return info;
  }) as typeof fsPromises.lstat);
  await assert.rejects(handlerFor(fixture.deps).precheck({ entity }), { code: "EIO" });
  mode = "dev";
  assert.equal(await handlerFor(fixture.deps).precheck({ entity }), "live's themes folder spans two disks; nothing was written");
});

test("precheck() fails, not refuses, when a blob becomes a library document between its two ownership checks", async (t) => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const blobRepo = fixture.deps.ports.media!.assetBlobRepo as InMemoryAssetBlobRepo;
  let calls = 0;
  t.mock.method(blobRepo, "findByHash", async (required: { workspaceId: string; sha256: string }): Promise<AssetBlobRecord | null> => {
    calls += 1;
    if (calls === 1) return null;
    return { id: "blob-1", workspaceId: required.workspaceId, sha256: required.sha256, storageKey: "k", createdByPrincipal: "owner", createdAt: "2026-09-24T12:00:00.000Z", status: "active", documentOwned: true };
  });
  await assert.rejects(handlerFor(fixture.deps).precheck({ entity }), blockedWith("Library documents cannot be published"));
});

test("precheck() refuses before staging when an incoming blob is already a library document", async (t) => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const blobRepo = fixture.deps.ports.media!.assetBlobRepo as InMemoryAssetBlobRepo;
  t.mock.method(blobRepo, "findByHash", async (required: { workspaceId: string; sha256: string }): Promise<AssetBlobRecord | null> =>
    ({ id: "blob-1", workspaceId: required.workspaceId, sha256: required.sha256, storageKey: "k", createdByPrincipal: "owner", createdAt: "2026-09-24T12:00:00.000Z", status: "active", documentOwned: true }));
  assert.equal(await handlerFor(fixture.deps).precheck({ entity }), "Library documents cannot be published");
  assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), ORIGINAL_BASIC);
  assert.equal(await exists(path.join(fixture.destThemes, ".publish-staging")), false);
});

test("apply() without its gateway wiring fails with what to wire", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  await assert.rejects(handlerFor({ ...fixture.deps, outbox: undefined }).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "k" }), {
    message: "publish-content: theme-files.apply() requires PublishContentDeps.changeSets/authorize/outbox, ports.media.blobStore and ports['theme-files'].themesDir — wire them from the real apply-loop composition root (features/publish-content/apply-loop.ts).",
  });
});

test("apply() blocks an id that is not a theme tree address and writes nothing", async () => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  await assert.rejects(handlerFor(fixture.deps).apply({ entity: { ...entity, id: "static/a/b" }, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "k" }),
    blockedWith("Theme: static/a/b was not published: 'static/a/b' is not a valid theme tree address"));
  assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), ORIGINAL_BASIC);
  assert.equal(await exists(path.join(fixture.destThemes, ".publish-staging")), false);
});

test("apply() fails on an unexpected lstat error at the swap and removes its staging folder", async (t) => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const realLstat = fsPromises.lstat;
  const target = path.join(fixture.destThemes, "static/basic");
  // The link check (precheck) and the swap both lstat the target; fail only the swap's, which runs
  // once the staging folder exists.
  mockFs(t, "lstat", (async (p: string) => {
    if (p === target && existsSync(path.join(fixture.destThemes, ".publish-staging"))) throw eio(p);
    return realLstat(p);
  }) as typeof fsPromises.lstat);
  await assert.rejects(handlerFor(fixture.deps).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "k" }), { code: "EIO" });
  assert.deepEqual(await readTree(target), ORIGINAL_BASIC);
  assert.deepEqual(await readdir(path.join(fixture.destThemes, ".publish-staging")), []);
});

test("pruning skips another tree's previous copy and keeps a key folder that still holds one", async () => {
  const fixture = await makeFixture();
  const previous = path.join(fixture.destThemes, ".publish-previous");
  await writeTree(path.join(previous, "k-other-only/static/other"), { "theme.json": "{}" });
  await writeTree(path.join(previous, "k-shared/static/basic"), ORIGINAL_BASIC);
  await writeTree(path.join(previous, "k-shared/static/other"), { "theme.json": "{}" });
  const old = new Date("2020-01-01T00:00:00Z");
  await utimes(path.join(previous, "k-shared"), old, old);
  for (let i = 0; i < 2; i += 1) {
    await writeFile(path.join(fixture.sourceThemes, "static/basic/css/theme.css"), `header { order: ${i}; }`);
    const entity = await packAndStage(fixture);
    await handlerFor(fixture.deps).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: `prune-${i}` });
  }
  assert.equal(await exists(path.join(previous, "k-shared/static/basic")), false);
  assert.deepEqual(await readTree(path.join(previous, "k-shared")), { "static/other/theme.json": "{}" });
  assert.deepEqual(await readTree(path.join(previous, "k-other-only")), { "static/other/theme.json": "{}" });
});

test("backup pruning failure after a swap keeps the new tree live and the old backup recoverable", async t => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const previousRoot = path.join(fixture.destThemes, ".publish-previous");
  const oldestKey = path.join(previousRoot, "older-backup");
  const oldestTree = path.join(oldestKey, "static/basic");
  const priorBackup = { "theme.json": '{"id":"basic","name":"Older backup"}' };
  await writeTree(oldestTree, priorBackup);
  await writeTree(path.join(previousRoot, "recent-backup/static/basic"), ORIGINAL_BASIC);
  const old = new Date("2020-01-01T00:00:00Z");
  await utimes(oldestKey, old, old);
  const remove = fsPromises.rm;
  const pruneCalls: unknown[][] = [];
  mockFs(t, "rm", async (target, options) => {
    if (target !== oldestTree) return remove(target, options);
    pruneCalls.push([target, options]);
    throw eio(oldestTree);
  });

  const log = t.mock.method(console, "error", () => {});
  const idempotencyKey = "backup-prune-failed";
  await handlerFor(fixture.deps).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey });
  assert.deepEqual(pruneCalls, [[oldestTree, { recursive: true, force: true }]]);
  assert.deepEqual(log.mock.calls.map(call => call.arguments.map(line => JSON.parse(String(line)))), [[{
    level: "error", event: "theme.publish", errorCode: "EIO", message: "Could not remove old backup copies", error: "Error(EIO)",
  }]]);
  assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), SOURCE_BASIC);
  assert.deepEqual(await readTree(oldestTree), priorBackup);
  const key = createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 32);
  assert.deepEqual(await readTree(path.join(previousRoot, key, "static/basic")), ORIGINAL_BASIC);
});

test("an unexpected empty backup directory cleanup error is logged without disrupting publication", async t => {
  const fixture = await makeFixture();
  const entity = await packAndStage(fixture);
  const previousRoot = path.join(fixture.destThemes, ".publish-previous");
  const oldKey = path.join(previousRoot, "old-backup");
  const oldTier = path.join(oldKey, "static");
  await writeTree(path.join(oldTier, "basic"), ORIGINAL_BASIC);
  await writeTree(path.join(previousRoot, "newer-backup/static/basic"), ORIGINAL_BASIC);
  const old = new Date("2020-01-01T00:00:00Z");
  await utimes(oldKey, old, old);

  const removeDir = fsPromises.rmdir;
  mockFs(t, "rmdir", async (target, options) => {
    if (target !== oldTier) return removeDir(target, options);
    throw eio(oldTier);
  });
  const log = t.mock.method(console, "error", () => {});

  await handlerFor(fixture.deps).apply({ entity, expectedVersion: 0, principalId: OPERATOR_ID, idempotencyKey: "rmdir-fault" });
  assert.deepEqual(log.mock.calls.map(call => call.arguments.map(line => JSON.parse(String(line)))), [[{
    level: "error", event: "theme.publish", errorCode: "EIO", message: "Could not remove an empty backup directory", error: "Error(EIO)",
  }]]);
  assert.deepEqual(await readTree(path.join(fixture.destThemes, "static/basic")), SOURCE_BASIC);
  assert.deepEqual(await readdir(oldTier), []);
  assert.deepEqual(await readTree(path.join(previousRoot, "newer-backup/static/basic")), ORIGINAL_BASIC);
});
