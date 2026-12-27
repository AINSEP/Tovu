import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import * as yauzl from "yauzl";
import Database from "better-sqlite3";
import { zipFolderFiles } from "@jini-ai/agent-plugins/folder-zip";
import { createSiteShareBackend } from "../share-backend.js";
import { omitSecretStaticFiles } from "../share-secret-omission.js";
import { collectSiteBackupFiles } from "../sources.js";
import { resolveAgentPluginLayout } from "../../agent-plugins/layout.js";
import { SiteShareRegistry } from "../share-registry.js";
import { requireShareSecretFree, excludedSharePath, validateSharePath } from "../share-file-policy.js";
import type { CredentialWarning } from "@jini-ai/devops/backup/site/credential-warnings";
import type { SiteSharePlanContent } from "../plan-content.js";
import { sanitizeShareDatabase, rebuildImportDatabase } from "#src/server/runtime/composition/site-portability";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { closeSqliteConnection } from "#src/platform/db/kernel/drivers/sqlite";
import { runtimeSchemaVersion } from "#src/platform/site-dir/schema-guard";
import { createShareArchiveReader } from "../import-archive-reader.js";
import { verifySiteImport } from "../import-verifier.js";
import { registerAdminSiteShareRoutes } from "#src/server/runtime/composition/modules/system-site-shares";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import type { RouteDeps } from "#src/server/routes/types";
import { createBundledExportFilePolicy } from "#src/features/site-backup/bundled-export-file-policy";
import { SELECTED_AGENT_PLUGIN_PACKAGES } from "#src/features/agent-plugins/bundled-catalog";
import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";

/** The production bundled-file policy, bound the way the host composition root binds it. */
const bundledFilePolicy = () => createBundledExportFilePolicy({ selection: SELECTED_AGENT_PLUGIN_PACKAGES });

const key = "ghp_" + "a".repeat(36);
const stamp = "2026-11-03T00:00:00Z";

// Mutations: return false/refuse on a warning, or suppress provider-shaped warning collection.
test("requireShareSecretFree currently includes files with secret warnings (BK-R/hardening decides refusal)", () => {
  const credentialWarnings: CredentialWarning[] = [];
  const bytes = Buffer.from(`export const token = "${key}";`);
  assert.equal(requireShareSecretFree({ path: "themes/static/site/credential.js", bytes }, { credentialWarnings }), true);
  assert.ok(credentialWarnings.some(warning => warning.path === "themes/static/site/credential.js" && warning.kind === "provider key shape"));
  assert.equal(JSON.stringify(credentialWarnings).includes(key), false);
  assert.deepEqual(bytes, Buffer.from(`export const token = "${key}";`));
});

// Regression (2026-12-22): every export warned about a "labeled secret" in Tovu's own guide, because
// its text read "App secret: `deployment_ops_set_secret`", a label followed by a value.
test("Tovu's own assistant guide raises no credential warning", async () => {
  const credentialWarnings: CredentialWarning[] = [];
  const guide = "content/agent-plugins/how-tovu-works/skills/how-tovu-works/SKILL.md";
  requireShareSecretFree({ path: guide, bytes: await readFile(guide) }, { credentialWarnings });
  assert.deepEqual(credentialWarnings, []);
});

test("credential-looking files stay included and warnings contain only locations and match kinds", () => {
  const credentialWarnings: CredentialWarning[] = [];
  for (const [path, text] of [["themes/site/private-key.pem", ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ") + "\nfixture\n-----END PRIVATE KEY-----"],
    ["themes/site/.env", `TOKEN=${key}`], ["themes/site/SKILL.md", "Token = the access-policy token"], ["themes/site/main.js", JSON.stringify(key)]]) {
    assert.equal(excludedSharePath({ path: path! }), false);
    assert.equal(requireShareSecretFree({ path: path!, bytes: Buffer.from(text!) }, { credentialWarnings }), true);
    assert.ok(credentialWarnings.some(warning => warning.path === path));
  }
  assert.ok(credentialWarnings.some(warning => warning.kind === "private key"));
  assert.ok(credentialWarnings.some(warning => warning.kind === "provider key shape"));
  assert.ok(credentialWarnings.some(warning => warning.kind === "labeled secret"));
  assert.equal(JSON.stringify(credentialWarnings).includes(key), false);
  assert.throws(() => validateSharePath({ path: "themes/../escape" }), { code: "UNSAFE_PATH" });
});

async function prepareWarnedShareFixture({ t, databaseText = key }: { t: TestContext; databaseText?: string }) {
  const directory = await mkdtemp(path.join(tmpdir(), "credential-warning-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const db = openContentDb({ filePath: ":memory:" }); t.after(() => closeSqliteConnection({ source: db }));
  db.$client.prepare("INSERT INTO workspaces(id,name,slug,created_at) VALUES ('ws','Site','site',?)").run(stamp);
  db.$client.prepare("INSERT INTO posts(id,workspace_id,title,slug,body_json,status,kind,updated_at,version) VALUES (?,'ws','Title',?,?,'draft','post',?,1)").run("one", databaseText, JSON.stringify({ text: databaseText }), stamp);
  const projected = await sanitizeShareDatabase({ snapshot: db.$client.serialize() });
  const fresh = new Database(projected.bytes); t.after(() => fresh.close());
  assert.equal(fresh.prepare("SELECT body_json FROM posts").get() && projected.bytes.includes(Buffer.from(databaseText)), true);
  assert.equal(Boolean(projected.credentialWarnings?.some(warning => warning.path === "content.db:posts.body_json")), databaseText === key);
  const plan: SiteSharePlanContent = { target: { kind: "zip" }, profile: "share", database: { bytes: projected.bytes, watermarkAtCapture: 1 },
    credentialWarnings: projected.credentialWarnings, files: [], bufferedFiles: [
      { path: "settings.json", content: Buffer.from('{"name":"Site"}') },
      { path: "agent-plugins/custom/package/SKILL.md", content: Buffer.from(`Token = the access-policy token\n${key}`) },
      { path: "agent-plugins/custom/package/plugin.json", content: Buffer.from('{}') },
    ], plugins: [{ kind: "agent", id: "custom", version: "1", digest: "a".repeat(64), enabled: true, shipped: true }],
    include: { database: true, media: true, themes: true, plugins: true, settings: true }, skipped: [], scopeNotes: {},
    totalBytes: projected.bytes.length + 500, site: { name: "Site", folderName: "site" }, schema: runtimeSchemaVersion(), tovuVersion: "test", createdAt: stamp };
  return { directory, plan };
}

test("a warned export is blocked by default before an artifact is recorded", async t => {
  const { directory, plan } = await prepareWarnedShareFixture({ t });
  const registry = new SiteShareRegistry({ directory, now: () => Date.now() });
  const backend = createSiteShareBackend({ createBundledFilePolicy: bundledFilePolicy, registry, site: "ws",
    prepare: async () => plan, zip: zipFolderFiles, delivery: async () => undefined });
  await assert.rejects(backend.create({ principalId: "owner", signal: new AbortController().signal }, { waitMs: 60_000 }),
    { code: "UNSAFE_FILE" });
  assert.deepEqual(await backend.list({}), []);
});

test("by default an export leaves out extension files that seem to hold a password or key, and says which", async t => {
  const { directory, plan } = await prepareWarnedShareFixture({ t, databaseText: "plain words" });
  const site = path.join(directory, "source"), theme = path.join(site, "themes", "static", "site");
  await mkdir(theme, { recursive: true });
  await writeFile(path.join(theme, "theme.json"), JSON.stringify({ tier: "static" }));
  await writeFile(path.join(theme, "keys.js"), `export const token = "${key}";`);
  const { files } = await collectSiteBackupFiles({ sources: { siteDir: site, mediaUploadsDir: path.join(site, "uploads"), themesDir: path.join(site, "themes"),
    agentPlugins: resolveAgentPluginLayout({ siteDir: site }, { env: { TOVU_AGENT_PLUGINS_DIR: path.join(site, "agent-plugins") } }),
    skillsDir: path.join(site, "skills"), tovuVersion: "test", bundledPluginIds: new Set<string>() } as Parameters<typeof collectSiteBackupFiles>[0]["sources"],
    include: { database: false, media: false, themes: true, plugins: false, settings: false } });
  const registry = new SiteShareRegistry({ directory: path.join(directory, "shares"), now: () => Date.now() });
  const backend = createSiteShareBackend({ createBundledFilePolicy: bundledFilePolicy, registry, site: "ws",
    prepare: async () => ({ ...plan, files }), zip: zipFolderFiles, delivery: async () => undefined });
  const created = await backend.create({ principalId: "owner", signal: new AbortController().signal }, { waitMs: 60_000 }) as { shareId: string; credentialWarnings: CredentialWarning[]; needsAcknowledgement: boolean; notices?: string[] };
  assert.deepEqual(created.credentialWarnings, []);
  assert.equal(created.needsAcknowledgement, false);
  const notice = created.notices?.find(text => text.startsWith("Left out")) ?? "";
  assert.match(notice, /agent-plugins\/custom\/package\/SKILL\.md/);
  assert.match(notice, /themes\/site\/keys\.js/);
  assert.equal(notice.includes(key), false);
  const imported = await verifySiteImport({ archive: await readFile(registry.artifactPath(created)), reader: createShareArchiveReader({ yauzl }), sanitize: rebuildImportDatabase, schema: runtimeSchemaVersion() });
  assert.equal([...imported.files.values()].some(bytes => bytes.includes(Buffer.from(key))), false);
  // Import maps archive paths back to runtime theme folders, so match the file rather than one layout.
  assert.ok([...imported.files.keys()].some(file => file.startsWith("themes/") && file.endsWith("site/theme.json")), "clean files still travel");
  assert.equal(plan.bufferedFiles?.length, 3, "the prepared plan is not mutated");
});

test("a static download leaves out built files that seem to hold a password or key", () => {
  const notices: string[] = [];
  const kept = omitSecretStaticFiles({ files: [{ path: "index.html", content: Buffer.from("<html></html>") },
    { path: "assets/app.js", content: Buffer.from(`const token = "${key}";`) }] }, { notices });
  assert.deepEqual(kept.map(file => file.path), ["index.html"]);
  assert.match(notices.join(" "), /assets\/app\.js/);
  assert.equal(notices.join(" ").includes(key), false);
});

test("export keeps database values and complete plugin packages; download requires a durable acknowledgement", async t => {
  const routeErrors = createRouteIncidentReporter().errors;
  const { directory, plan } = await prepareWarnedShareFixture({ t });
  const registry = new SiteShareRegistry({ directory, now: () => Date.now() });
  const backend = createSiteShareBackend({ createBundledFilePolicy: bundledFilePolicy, blockSecretLookingExports: async () => false, registry, site: "ws", prepare: async () => plan, zip: zipFolderFiles, delivery: async () => undefined });
  const created = await backend.create({ principalId: "owner", signal: new AbortController().signal }, { waitMs: 60_000 }) as { shareId: string; credentialWarnings: CredentialWarning[]; needsAcknowledgement: boolean; url: string | null };
  assert.equal(created.needsAcknowledgement, true); assert.equal(created.url, null);
  assert.ok(created.credentialWarnings.some(warning => warning.path === "agent-plugins/custom/package/SKILL.md"));
  assert.equal(JSON.stringify(created.credentialWarnings).includes(key), false);
  const pendingRow = (await registry.get({ shareId: created.shareId }))!;
  assert.equal(await registry.findToken(pendingRow), null, "public tokens cannot bypass acknowledgement");
  const archive = await readFile(registry.artifactPath(created));
  const imported = await verifySiteImport({ archive, reader: createShareArchiveReader({ yauzl }), sanitize: rebuildImportDatabase, schema: runtimeSchemaVersion() });
  assert.ok([...imported.files.values()].some(bytes => bytes.includes(Buffer.from(key))));
  assert.ok(imported.database.includes(Buffer.from(key)));
  assert.equal(imported.plugins.length, 1); assert.equal(imported.trustedPlugins.length, 0);
  assert.ok(imported.credentialWarnings!.some(warning => warning.path === "content.db:posts.body_json"));
  let allowed = false;
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerAdminSiteShareRoutes({ errors: routeErrors, app, deps: { workspaceId: "ws", authorize: async () => ({ allowed, reason: "fixture" }), siteShareBackend: backend } as unknown as RouteDeps });
  const root = `/api/admin/v1/workspaces/ws/site-shares/${created.shareId}`;
  assert.equal((await dispatchJsonRequest(app, "POST", root + "/acknowledge", {})).status, 403);
  assert.equal((await registry.get({ shareId: created.shareId }))?.needsAcknowledgement, true);
  allowed = true;
  const blocked = await dispatchJsonRequest(app, "GET", root + "/download");
  assert.equal(blocked.status, 403, "the owner must acknowledge warned bytes before downloading");
  assert.deepEqual(blocked.body, { error: { code: "ACKNOWLEDGE_CREDENTIALS", message: "This export may contain credentials. Review the warnings and acknowledge that you understand before downloading.", details: { credentialWarnings: created.credentialWarnings } } });
  const acknowledged = await dispatchJsonRequest(app, "POST", root + "/acknowledge", {});
  assert.equal(acknowledged.status, 200, "the owner can acknowledge the private download");
  const reopened = new SiteShareRegistry({ directory, now: () => Date.now() });
  assert.equal((await reopened.get({ shareId: created.shareId }))?.needsAcknowledgement, false);
  assert.equal((await backend.list({}))[0]?.needsAcknowledgement, false);
  assert.equal(await registry.findToken(pendingRow), null, "warned exports remain private after acknowledgement");
  assert.equal((await dispatchJsonRequest(app, "POST", root + "/acknowledge", {})).status, 200);
  // sendFile needs real HTTP backpressure/drain handling, absent from the in-memory socket.
  const origin = await startTestServer(app, t);
  const downloaded = await fetch(origin + root + "/download");
  assert.equal(downloaded.status, 200);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), archive);
  assert.equal((await dispatchJsonRequest(app, "POST", root.replace("workspaces/ws/", "workspaces/other/") + "/acknowledge", {})).status, 404);
  await registry.disable({ shareId: created.shareId, site: "ws" });
  assert.equal((await dispatchJsonRequest(app, "POST", root + "/acknowledge", {})).status, 404);
  assert.equal((await reopened.get({ shareId: created.shareId }))?.status, "revoked");
});

test("old share rows without warning metadata remain acknowledged", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "legacy-share-warning-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const shareId = "00000000-0000-0000-0000-000000000001";
  await writeFile(path.join(directory, shareId + ".json"), JSON.stringify({ shareId, site: "ws", status: "active" }));
  const row = await new SiteShareRegistry({ directory, now: () => Date.now() }).get({ shareId });
  assert.deepEqual(row?.credentialWarnings, []); assert.equal(row?.needsAcknowledgement, false);
});
