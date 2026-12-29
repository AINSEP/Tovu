import { newsletterSqlDeps } from "#src/features/newsletter/repo.sqlite";
import { SqlNewsletterListRepo } from "@jini-ai/user-management/newsletter/repo-subscribers";
import { createDurableJsonFile, createNodeDurableJsonPorts, withFileLock } from "@jini-ai/platform/fs";
import { createSiteImportPayloadFs } from "#src/server/runtime/composition/site-import-payload-fs";
import { createSite } from "#src/server/runtime/composition/site-dir";
/** Real A→B fixtures, isolated catalog/home and real SQLite; no owner files or running server. */
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { login } from "@jini-ai/user-management/server";
import { AuthInvalidCredentialsError } from "@jini-ai/user-management";
import argon2 from "argon2";
import { createSqliteIdentityRouteDeps } from "../../identity/wiring.js";
import { createPermissionGrantRegistry } from "@jini-ai/user-management/identity/permission-grants";
import { contentKernel } from "../../../platform/db/content-kernel.js";
import { identityServiceDepsFrom } from "../../../server/inbound/admin-http/routes/users/deps.js";
import { resolveSiteDatabasePaths } from "../../../platform/site-dir/site-databases.js";
import { readTemplate } from "../../../platform/site-dir/read-template.js";
import type { TestContext } from "node:test";
import { zipFolderFiles } from "@jini-ai/agent-plugins/folder-zip";
import * as yauzl from "yauzl";
import { openContentDb } from "../../../platform/db/sqlite/content-db.js";
import { closeSqliteConnection } from "../../../platform/db/kernel/drivers/sqlite.js";
import { sanitizeShareDatabase, rewriteArchiveMedia, rebuildImportDatabase, restoreStagedImport } from "#src/server/runtime/composition/site-portability";
import { runtimeSchemaVersion } from "../../../platform/site-dir/schema-guard.js";
import { createSitesWorkspace } from "../../../platform/site-dir/sites-home.js";
import { buildShareZip } from "../share-zip.js";
import { fixtureArchivePlan, fixtureManifest } from "./archive.fixture.js";
import { createSiteImportBackend } from "../import-backend.js";
import { SiteImportRegistry } from "@jini-ai/devops/backup/site/import-registry";
import { createShareArchiveReader } from "../import-archive-reader.js";
import { SHARE_LIMITS } from "@tovu/contracts/site-share-limits";
import { prepareShareContent } from "../share-preparation.js";

import { resolveAgentPluginLayout } from "../../agent-plugins/layout.js";
import { removeFrozenPackageTree } from "../../agent-plugins/lifecycle.js";
import { FIRST_PARTY_DATA_MODULES } from "../../../server/runtime/composition/data-modules.js";
import { declareDataModule } from "@jini-ai/db/data-modules";
import { ensureDefaultList } from "@jini-ai/user-management/newsletter/lists";

import type { SiteSharePlanContent } from "../plan-content.js";
import { jiniSitePlugins, sitePluginManifest } from "./fixtures/site-plugin.fixture.js";
import { onTeardown } from "#src/__tests__/fixtures/teardown";
import { THEME_PLACEMENT_CHECKS } from "#src/server/runtime/composition/theme-placement-checks";
import { TOVU_BUNDLED_PLUGIN_IDS } from "#src/server/runtime/composition/site-deps/bundled-plugin-ids";

export const OWNER_PASSWORD = "recipient-only-password";
export const MEDIA = Buffer.from("import-media-fixture");
export const HASH = createHash("sha256").update(MEDIA).digest("hex");
export const STORAGE_KEY = "ws/ws/blobs/" + HASH.slice(0, 2) + "/" + HASH;
export const reader = createShareArchiveReader({ yauzl });
export const stamp = "2026-10-18T00:00:00.000Z";
// Tier-3, so Jini's installer requires `server/index.mjs` (install.ts checkTierAndCode).
const CUSTOM_PLUGIN = { id: "custom", version: "1.0.0", package: { "server/index.mjs": "export default {};" } };

/**
 * The fixture's site plugin entries, laid out the way Jini's installer leaves them: each
 * `plugins/<id>/package/<file>` goes into `<installDir>/<id>/1.0.0/`; any other `plugins/<id>/<file>`
 * is runtime data beside the package in that version folder. Every file keeps its supplied bytes, the
 * manifest too, so a hostile case's own manifest is never repaired; a plugin supplied without one gets
 * the manifest whose integrity lists its package files.
 */
function installFixtureSitePlugins(required: { installDir: string; files: ReadonlyMap<string, Buffer> }): void {
  const plugins = new Map<string, { package: Record<string, Buffer>; extra: Record<string, Buffer> }>();
  for (const [name, bytes] of required.files) {
    const match = /^plugins\/([^/]+)\/(package\/)?(.+)$/.exec(name);
    if (!match) continue;
    const plugin = plugins.get(match[1]!) ?? { package: {}, extra: {} };
    (match[2] ? plugin.package : plugin.extra)[match[3]!] = bytes;
    plugins.set(match[1]!, plugin);
  }
  for (const [id, plugin] of plugins) {
    const manifest = plugin.package["jini.plugin.json"] ?? Buffer.from(sitePluginManifest({ id, version: "1.0.0", package: plugin.package }));
    for (const [relative, bytes] of Object.entries({ ...plugin.extra, ...plugin.package, "jini.plugin.json": manifest })) {
      const target = path.join(required.installDir, id, "1.0.0", relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes);
    }
  }
}

export async function importFixture(t: TestContext, placement: "inSite" | "appData" = "inSite") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-import-b-"));
  let openedDb: ReturnType<typeof openContentDb> | undefined;
  // An agent-plugin import seeds frozen (read-only) package trees, which a plain rmSync cannot remove.
  // One hook owns all resources: throwing from an earlier hook would skip a later DB close.
  onTeardown({ t, step: async () => {
    try { if (openedDb) closeSqliteConnection({ source: openedDb }); }
    finally {
      try { await removeFrozenPackageTree({ root }); }
      finally { fs.rmSync(root, { recursive: true, force: true }); }
    }
  } });
  fs.mkdirSync(path.join(root, "sites"));
  const options = { homeDir: root, cwd: root, appDataDir: path.join(root, "profile"), env: { TOVU_SITES_HOME: path.join(root, "sites") } };
  const workspace = createSitesWorkspace({}, options);
  workspace.updateConfig({ patch: { databases: placement } });
  const db = openedDb = openContentDb({ filePath: ":memory:" });
  db.$client.prepare("INSERT INTO workspaces (id,slug,name,created_at) VALUES ('ws','portable','Portable',?)").run(stamp);
  for (const [index, status] of ["draft", "published", "published", "draft"].entries()) {
    db.$client.prepare("INSERT INTO posts (id,workspace_id,title,slug,body_json,status,kind,updated_at,autosave_json,publish_at,version) VALUES (?,'ws',?,?,?, ?,?,?,?, ?,1)")
      .run("post-" + index, "Title " + index, "slug-" + index, '{"type":"doc"}', status, index % 2 ? "page" : "post", stamp, '{"title":"standing draft"}', index === 1 ? "2030-01-01T00:00:00.000Z" : null);
  }
  db.$client.prepare("INSERT INTO presentation_settings (workspace_id,active_theme_id,updated_at) VALUES ('ws','static/site',?)").run(stamp);
  db.$client.prepare("INSERT INTO menus (id,workspace_id,slug,title,status,doc_json,locations_json,updated_at,version) VALUES ('menu','ws','main','Main','active','{\"items\":[]}','[\"header\"]',?,1)").run(stamp);
  db.$client.prepare("INSERT INTO nav_location_bindings (workspace_id,location_key,menu_id,bound_at) VALUES ('ws','header','menu',?)").run(stamp);
  db.$client.prepare("INSERT INTO asset_blobs (id,workspace_id,sha256,storage_key,created_by_principal,created_at,status) VALUES ('blob','ws',?,?,'source-owner',?,'active')").run(HASH, STORAGE_KEY, stamp);
  db.$client.prepare("INSERT INTO media (id,workspace_id,title,alt,caption,credit,source_sha256,status,created_at,updated_at,version) VALUES ('media','ws','Image','','','',?,'active',?,?,1)").run(HASH, stamp, stamp);
  db.$client.prepare("INSERT INTO principals (id,workspace_id,kind,display_name,status,created_at) VALUES ('source-owner','ws','user','Source','active',?)").run(stamp);
  const sourceHash = await argon2.hash("source-password");
  assert.equal(await argon2.verify(sourceHash, "source-password"), true);
  db.$client.prepare("INSERT INTO identity_users (principal_id,workspace_id,username,password_hash) VALUES ('source-owner','ws','admin',?)").run(sourceHash);
  db.$client.prepare("INSERT INTO sessions (id,workspace_id,principal_id,token_hash,created_at,expires_at) VALUES ('session','ws','source-owner','source-session',?,?)").run(stamp, stamp);
  db.$client.prepare("INSERT INTO secrets_vault (workspace_id,id,kind,owner_key,label,is_default,revision,meta,created_at,updated_at) VALUES ('ws','vault','custom','tovu','source-secret',0,1,'{}',?,?)").run(stamp, stamp);
  db.$client.exec("CREATE TABLE ai_chats(payload TEXT); INSERT INTO ai_chats VALUES ('source-chat-private')");
  const safe = await sanitizeShareDatabase({ snapshot: db.$client.serialize() });
  db.$client.exec("DROP TABLE ai_chats");
  const files = new Map([
    ["database/content.db", safe.bytes], ["uploads/" + STORAGE_KEY, MEDIA],
    ["themes/static/site/index.html", Buffer.from("<main>Portable</main>")],
    ["themes/static/site/theme.json", Buffer.from('{"id":"site","name":"Portable","version":"1.0.0","tier":"static"}')],
    ["themes/static/site/tokens.json", Buffer.from("{}")],
    ["themes/static/site/pages/index.html", Buffer.from('<!doctype html><html><head><link rel="stylesheet" href="../css/styles.css" /></head><body>Portable</body></html>')],
    ["themes/static/site/css/styles.css", Buffer.from("body{margin:0}")],
    ["themes/static/site/js/site.js", Buffer.from("window.importedTheme = true;")],
    ["themes/code/executable/theme.json", Buffer.from('{"id":"executable","tier":"code"}')],
    ["themes/code/executable/index.ts", Buffer.from("throw new Error('must never execute')")],
    // An installed site plugin, as its archive carries it (manifest plus the files its integrity lists).
    ["plugins/custom/package/jini.plugin.json", Buffer.from(sitePluginManifest(CUSTOM_PLUGIN))],
    ["plugins/custom/package/server/index.mjs", Buffer.from(CUSTOM_PLUGIN.package["server/index.mjs"])],
    ["skills/custom/SKILL.md", Buffer.from("Never execute on import")],
    ["settings/config.json", Buffer.from('{"name":"Portable","domain":null,"port":null}')],
  ]);
  const runtimePlan: SiteSharePlanContent = {
    target: { kind: "zip" }, profile: "share", createdAt: stamp, tovuVersion: "test", schema: runtimeSchemaVersion(),
    site: { name: "Portable", folderName: "portable" }, include: { database: true, media: true, themes: true, plugins: true, settings: true }, scopeNotes: {}, skipped: [],
    database: { bytes: safe.bytes, watermarkAtCapture: 0 }, files: [],
    bufferedFiles: [...files].filter(([name]) => name !== "database/content.db").map(([name, content]) => ({ path: name, content })),
    totalBytes: [...files.values()].reduce((n, bytes) => n + bytes.length, 0),
  };
  const plan = fixtureArchivePlan({ plan: runtimePlan });
  const payload = {
    fs: createSiteImportPayloadFs({}), clock: { nowMs: () => Date.now() }, lock: { withFileLock },
    readJsonAt: ({ file }: { file: string }, _optional = {}) => createDurableJsonFile({ ...createNodeDurableJsonPorts({}), filePath: file, notices: { prefix: "Site imports", lockTimeout: () => "Import registry is busy." } }).read({}),
    writeJsonAt: ({ file, value }: { file: string; value: unknown }, _optional = {}) => createDurableJsonFile({ ...createNodeDurableJsonPorts({}), filePath: file, notices: { prefix: "Site imports", lockTimeout: () => "Import registry is busy." } }).write({ value }),
  };
  const registry = new SiteImportRegistry({ directory: path.join(root, "private"), payload });
  fs.mkdirSync(registry.payloadDirectory, { mode: 0o700 });
  const started: string[] = [];
  // No index authority here: nothing is ever refused and there is no snapshot to retire.
  const authority = { refusal: () => undefined, retire: () => ({ removed: 0, finished: true }) };
  const backendPorts = { authority, registry, workspace, reader, createSite, restoreStagedImport, sanitize: rebuildImportDatabase, themeChecks: THEME_PLACEMENT_CHECKS, schema: runtimeSchemaVersion(),
    http: { send: async () => { throw new Error("unexpected network"); } },
    startSite: async ({ name }: { name: string }) => { started.push(name); return { adminUrl: "http://localhost:3101/admin", status: "running" }; },
    creationOptions: options,
  };
  const backend = createSiteImportBackend(backendPorts);
  const archive = await buildShareZip({ plan, zip: zipFolderFiles });
  // Hostile fixtures bypass A's projection, but retain a schema-valid DB and exact ZIP hashes.
  const archiveWithDatabase = async (snapshot: Buffer, optional: { unlisted?: ReadonlyMap<string, Buffer> } = {}) => {
    const nextPlan = fixtureArchivePlan({ plan: { ...runtimePlan, database: { bytes: snapshot, watermarkAtCapture: 0 } }, files });
    const entries = new Map(nextPlan.bufferedFiles!.map(file => [file.path, file.content])); entries.set("content.db", snapshot);
    entries.set("manifest.json", Buffer.from(fixtureManifest({ plan: nextPlan, files: entries })));
    for (const [name, bytes] of optional.unlisted ?? []) entries.set(name, bytes);
    const picked = [...entries].map(([name, bytes]) => {
      const file = new File([bytes as BlobPart], name.split("/").at(-1)!);
      Object.defineProperty(file, "webkitRelativePath", { value: "share/" + name });
      return file;
    });
    return Buffer.from(await (await zipFolderFiles({ files: picked, maxBytes: SHARE_LIMITS.maxArchiveBytes })).arrayBuffer());
  };
  const prepareProductionShare = async () => {
    const siteDir = path.join(root, "source");
    fs.mkdirSync(siteDir, { recursive: true });
    for (const [name, bytes] of files) {
      if (name.startsWith("database/") || name.startsWith("uploads/") || name.startsWith("plugins/")) continue;
      const relative = name.startsWith("settings/") ? name.slice("settings/".length) : name;
      fs.mkdirSync(path.dirname(path.join(siteDir, relative)), { recursive: true });
      fs.writeFileSync(path.join(siteDir, relative), bytes);
    }
    const installDir = path.join(siteDir, "plugins");
    installFixtureSitePlugins({ installDir, files });
    fs.writeFileSync(path.join(siteDir, ".site-meta.json"), JSON.stringify({ siteId: "source-site", schemaVersion: runtimeSchemaVersion().index }));
    const readKeys: string[] = [];
    const productionPlan = await prepareShareContent({
      snapshotRoot: root,
      sources: { siteDir, mediaUploadsDir: null, themesDir: path.join(siteDir, "themes"), bundledPluginIds: TOVU_BUNDLED_PLUGIN_IDS, skillsDir: path.join(siteDir, "skills"), agentPlugins: resolveAgentPluginLayout({ siteDir: siteDir }, { env: {} }), sitePlugins: jiniSitePlugins({ installDir }), tovuVersion: "test" },
      sanitize: sanitizeShareDatabase, rewriteMedia: rewriteArchiveMedia, imageTransformer: { transform: async () => assert.fail("fixture media is not raster") },
      blobStore: { get: async ({ storageKey }) => { assert.equal(storageKey, STORAGE_KEY); readKeys.push(storageKey); return MEDIA; }, sizeOf: async ({ storageKey }) => { assert.equal(storageKey, STORAGE_KEY); return MEDIA.length; } },
      dbOps: { getCapabilities: async () => ({ restorePoint: { costClass: "cheap", kind: "file-snapshot" } }), captureRestorePoint: async () => {
        const artifactRef = path.join(root, "share-snapshot.db");
        fs.writeFileSync(artifactRef, db.$client.serialize());
        return { artifactRef, watermarkAtCapture: 42 };
      }, restoreFromArtifact: async () => { throw new Error("must not restore source"); } },
    });
    assert.deepEqual(readKeys, [STORAGE_KEY], "object-storage media must be read through the store");
    assert.equal(fs.existsSync(path.join(siteDir, "uploads", STORAGE_KEY)), false);
    const notices = [...(productionPlan.notices ?? [])];
    const credentialWarnings = [...(productionPlan.credentialWarnings ?? [])];
    const archive = await buildShareZip({ plan: productionPlan, zip: zipFolderFiles }, { notices, credentialWarnings });
    return { archive, plan: { ...productionPlan, notices, credentialWarnings }, readKeys };
  };
  const assertOwnerLogin = async (required: { dir: string; rejectedPassword: string }) => {
    const imported = openContentDb({ filePath: resolveSiteDatabasePaths({ dir: required.dir }, { workspace }).contentDbPath });
    try {
      const workspaceId = readTemplate({ templateId: "starter" }).seed.workspace.id;
      const clock = { nowMs: () => Date.now(), nowIso: () => new Date().toISOString() }, idGen = { newId: () => randomUUID() };
      const identity = createSqliteIdentityRouteDeps({ db: contentKernel({ store: imported }), workspaceId, clock, idGen,
        permissionGrants: createPermissionGrantRegistry({}), ownerCredentials: { username: "admin", password: "deployment-password" } });
      await identity.identityReady;
      const deps = identityServiceDepsFrom({ ...identity, clock, idGen });
      const input = { workspaceId, username: "admin", password: OWNER_PASSWORD };
      assert.equal((await login({ deps, input })).principal.id, await identity.ownerPrincipalId);
      await assert.rejects(login({ deps, input: { ...input, password: required.rejectedPassword } }), AuthInvalidCredentialsError);
    } finally { closeSqliteConnection({ source: imported }); }
  };
  return { root, db, safe, files, archive, plan, payload, registry, backend, backendPorts, workspace, started, assertOwnerLogin, archiveWithDatabase, prepareProductionShare };
}

/** Seed the real default list plus populated private tables; all private fields carry a sentinel. */
export async function seedPluginShareData({ db }: { db: ReturnType<typeof openContentDb> }, _options: Record<string, never> = {}): Promise<void> {
  for (const decl of FIRST_PARTY_DATA_MODULES.filter(decl => ["newsletter", "comments"].includes(decl.pluginId))) {
    const result = await declareDataModule({ db: contentKernel({ store: db }), dbPath: ":memory:", decl });
    assert.equal(result.ok, true, result.error?.message);
    for (const table of decl.tables) {
      if (table.portability?.kind !== "private") continue;
      const columns = table.columns.map(column => '"' + column.name + '"').join(",");
      const values = table.columns.map(column => column.name === "workspace_id" ? "ws" : column.type === "TEXT" ? "private-visitor@example.test" : 1);
      db.$client.prepare(`INSERT INTO "p_${decl.pluginId}__${table.name}" (${columns}) VALUES (${values.map(() => "?").join(",")})`).run(...values);
    }
  }
  await ensureDefaultList({ deps: { listRepo: new SqlNewsletterListRepo(newsletterSqlDeps({ store: db })), clock: { nowIso: () => stamp }, ids: { newId: () => "default-list" } }, input: { workspaceId: "ws" } });
  // Historical/additive per-person fields must not travel with otherwise portable lists.
  db.$client.exec("ALTER TABLE p_newsletter__lists ADD COLUMN owner_email TEXT");
  db.$client.prepare("UPDATE p_newsletter__lists SET owner_email=?").run("private-visitor@example.test");
}
