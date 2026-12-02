import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { fixtureArchivePlan, fixtureManifest } from "./archive.fixture.js";
import { parseArchiveManifest } from "../archive-manifest.js";
import type { SiteSharePlanContent } from "../plan-content.js";

const basePlan: SiteSharePlanContent = {
  target: { kind: "zip" }, profile: "share", database: null, files: [],
  include: { database: true, media: true, themes: true, plugins: true, settings: true },
  skipped: [], scopeNotes: {}, totalBytes: 0, site: { name: "Fixture Site", folderName: "fixture-site" },
  schema: { index: 1, tag: "fixture" }, tovuVersion: "test", createdAt: "2026-11-03T00:00:00Z",
};

test("an empty runtime plan synthesizes named settings and accounts for their exact bytes", () => {
  const projected = fixtureArchivePlan({ plan: { ...basePlan } });
  const settings = Buffer.from('{"name":"Fixture Site","template":{}}');

  assert.deepEqual(projected.bufferedFiles, [{ path: "settings.json", content: settings }]);
  assert.equal(projected.totalBytes, settings.length);
  assert.deepEqual(projected.media, []);
  assert.deepEqual(projected.plugins, []);
  assert.deepEqual(projected.files, []);
  assert.equal(basePlan.bufferedFiles, undefined);
});

test("explicit fixture files preserve settings bytes, flatten theme overrides and omit runtime ledgers and raw media", () => {
  const settings = Buffer.from('{"name":"Edited site","template":{"theme":"custom"}}');
  const plan = { ...basePlan, bufferedFiles: [{ path: "settings.json", content: Buffer.from("ignored") }] };
  const files = new Map([
    ["settings/config.json", settings], ["overrides/style.css", Buffer.from("body{color:red}")],
    ["database/content.db", Buffer.from("raw-db")], ["content.db", Buffer.from("raw-db-2")],
    ["uploads/raw", Buffer.from("raw-upload")], ["media/raw.bin", Buffer.from("raw-media")],
    ["themes/README.md", Buffer.from("runtime instructions")],
    ["agent-plugins/ws/ws/activations.json", Buffer.from("runtime activations")],
  ]);

  const projected = fixtureArchivePlan({ plan, files });

  assert.deepEqual(projected.bufferedFiles, [
    { path: "settings.json", content: settings },
    { path: "themes/__overrides__/style.css", content: Buffer.from("body{color:red}") },
  ]);
  assert.equal(projected.totalBytes, settings.length + Buffer.byteLength("body{color:red}"));
  assert.deepEqual(plan.bufferedFiles, [{ path: "settings.json", content: Buffer.from("ignored") }]);
  assert.equal(files.size, 8);
});

test("plugin fixtures retain agent build digests, default site digests and deduplicate package roots", () => {
  const digest = "b".repeat(64);
  const prefix = `agent-plugins/ws/ws/search/package/sha256/${digest}/`;
  const projected = fixtureArchivePlan({ plan: { ...basePlan, bufferedFiles: [
    { path: prefix + "plugin.json", content: Buffer.from("{}") },
    { path: prefix + "server.mjs", content: Buffer.from("export default 7;") },
    { path: "plugins/catalog/package/jini.plugin.json", content: Buffer.from('{"id":"catalog"}') },
  ] } });

  assert.deepEqual(projected.plugins, [
    { kind: "agent", id: "search", version: "1.0.0", digest: "b".repeat(64), enabled: false, shipped: true },
    { kind: "site", id: "catalog", version: "1.0.0", digest: "a".repeat(64), enabled: false, shipped: true },
  ]);
  assert.deepEqual(projected.bufferedFiles?.map(file => file.path), [
    "agent-plugins/search/package/plugin.json", "agent-plugins/search/package/server.mjs",
    "plugins/catalog/package/jini.plugin.json", "settings.json",
  ]);
});

test("a site package folder named sha256 does not invent a build digest", () => {
  const projected = fixtureArchivePlan({ plan: { ...basePlan, bufferedFiles: [
    { path: "plugins/docs/package/sha256/readme.txt", content: Buffer.from("ordinary package content") },
  ] } });

  assert.deepEqual(projected.plugins, [
    { kind: "site", id: "docs", version: "1.0.0", digest: "a".repeat(64), enabled: false, shipped: true },
  ]);
  assert.deepEqual(projected.bufferedFiles?.map(file => file.path), [
    "plugins/docs/package/sha256/readme.txt", "settings.json",
  ]);
});

test("media fixtures prefer their storage key, find renamed blobs by digest and omit absent or inactive documents", t => {
  // Only the fixture's SELECT contract is needed; no runtime migrations or unrelated seed state.
  const db = new Database(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE media (id TEXT, workspace_id TEXT, slug TEXT, original_filename TEXT,
    source_sha256 TEXT, kind TEXT, status TEXT);
    CREATE TABLE asset_blobs (workspace_id TEXT, sha256 TEXT, storage_key TEXT);`);
  const matching = Buffer.from("matching renamed blob");
  const matchingHash = createHash("sha256").update(matching).digest("hex");
  const rows = [
    ["a", null, null, "0".repeat(64), "at-key", "media", "active"],
    ["b", "guide", "handbook.pdf", matchingHash, "renamed-key", "document", "active"],
    ["c", "missing", "missing.png", "1".repeat(64), "absent-key", "media", "active"],
    ["d", "inactive", "old.pdf", "2".repeat(64), "inactive-key", "document", "inactive"],
  ];
  for (const [id, slug, filename, digest, key, kind, status] of rows) {
    db.prepare("INSERT INTO media VALUES (?, 'ws', ?, ?, ?, ?, ?)").run(id, slug, filename, digest, kind, status);
    db.prepare("INSERT INTO asset_blobs VALUES ('ws', ?, ?)").run(digest, key);
  }
  const snapshot = db.serialize();
  const atKey = Buffer.from("corrupt stored blob");
  const projected = fixtureArchivePlan({ plan: { ...basePlan, database: { bytes: snapshot, watermarkAtCapture: 7 } },
    files: new Map([["uploads/at-key", atKey], ["uploads/decoy", Buffer.from("decoy")],
      ["uploads/renamed", matching], ["uploads/inactive-key", Buffer.from("available inactive document")]]) });

  assert.deepEqual(projected.media, [
    { id: "a", slug: "a", path: "media/a.bin", sha256: createHash("sha256").update(atKey).digest("hex") },
    { id: "b", slug: "guide", path: "media/guide.pdf", sha256: matchingHash },
  ]);
  const settings = Buffer.from('{"name":"Fixture Site","template":{}}');
  assert.deepEqual(projected.bufferedFiles, [
    { path: "media/a.bin", content: atKey }, { path: "media/guide.pdf", content: matching },
    { path: "settings.json", content: settings },
  ]);
  assert.equal(projected.totalBytes, snapshot.length + atKey.length + matching.length + settings.length);
});

test("fixture manifests default absent media and plugins to empty and hash exactly the supplied files", () => {
  const files = new Map([["content.db", Buffer.from("db")], ["settings.json", Buffer.from("{}")]]);

  const manifest: unknown = JSON.parse(fixtureManifest({ plan: { ...basePlan }, files }));

  assert.deepEqual(manifest, {
    formatVersion: 2, profile: "share", schema: { index: 1, tag: "fixture" }, site: { name: "Fixture Site" },
    scopes: { database: true, media: true, themes: true, plugins: true, settings: true }, media: [], plugins: [],
    files: [
      { path: "content.db", bytes: 2, sha256: createHash("sha256").update("db").digest("hex") },
      { path: "settings.json", bytes: 2, sha256: createHash("sha256").update("{}").digest("hex") },
    ],
  });
});

test("fixture manifests preserve malformed media and plugin metadata for import-side validation", () => {
  const digest = "c".repeat(64);
  const plan: SiteSharePlanContent = { ...basePlan,
    media: [{ id: "doc", slug: "guide", path: "media/guide.pdf", sha256: digest }],
    plugins: [{ kind: "site", id: "catalog", version: "2.1.0", digest, enabled: true, shipped: false }],
  };

  const bytes = Buffer.from(fixtureManifest({ plan, files: new Map() }));
  const manifest: { media: unknown; plugins: unknown; files: unknown } = JSON.parse(bytes.toString("utf8"));

  assert.deepEqual(manifest.media, [{ id: "doc", slug: "guide", path: "media/guide.pdf", sha256: "c".repeat(64) }]);
  assert.deepEqual(manifest.plugins, [
    { kind: "site", id: "catalog", version: "2.1.0", digest: "c".repeat(64), enabled: true, shipped: false },
  ]);
  assert.deepEqual(manifest.files, []);
  // The missing media file is deliberate: reject it at import rather than while making the fixture.
  assert.throws(() => parseArchiveManifest({ bytes, schema: plan.schema }), { code: "INVALID_ARCHIVE" });
});
