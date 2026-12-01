import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { sql } from "kysely";
import { openSqliteFileKernel } from "@jini-ai/db/kernel/sqlite";
import { runMigrations } from "@jini-ai/db/migrate";
import { OWNER_STORE_LEDGER, ownerStoreMigrations } from "@jini-ai/db/owner-store";
import { SqlSecretsVaultRepo } from "@jini-ai/db/secrets-vault";
import { AesGcmSecretSealer, EnvOrFileKeyring, generateFileSiteKey } from "@jini-ai/platform/secrets";
import { SecretsVaultService } from "@jini-ai/platform/secrets/credential-sets";
import { type VaultSummary } from "@jini-ai/core/contracts/vault";
import { ownerContext } from "@jini-ai/platform/secrets/legacy-owner";
import { openNativeSqlite } from "#src/platform/db/kernel/drivers/sqlite";
import { createTovuVaultKinds } from "#src/platform/secrets/vault-kinds";
import { createSitesWorkspace } from "#src/platform/site-dir/sites-home";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";
import { runOwnerStoreCommand, type OwnerStoreAction, type OwnerStoreEntry } from "../../commands/owner-store.js";
import { openProjectStore } from '#src/server/runtime/composition/project-store';
import { createProjectKeys } from "#src/features/project-keys/host-bindings";

/** S2 boundary integration: a real project.db and, where a test needs one, a real legacy owner.db
 * at ledger 0000 written the way published 0.6.12 wrote it. Scoped to the CLI adapter; Jini owns
 * the reader's crypto and read-only tests, owner-store-import.unit.test.ts the per-entry plan.
 */
async function fixture() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-owner-cli-")));
  const userDataDir = path.join(home, "profile");
  fs.mkdirSync(userDataDir);
  const workspace = createSitesWorkspace({}, { homeDir: home, cwd: home, env: {}, sourceRoots: [], appDataDir: userDataDir });
  const output: string[] = [];
  const invoke = async ({ action, request = {}, profile = userDataDir }: {
    action: OwnerStoreAction; request?: Record<string, unknown>; profile?: string;
  }) => {
    let exitCode = 0;
    const reply = await runOwnerStoreCommand({ action }, { home, workspace,
      readRequest: async () => JSON.stringify({ userDataDir: profile, ...request }),
      output: line => output.push(line), setExitCode: code => { exitCode = code; } });
    assert.equal(exitCode, reply.ok ? 0 : 1);
    assert.equal(output.at(-1)?.trim().split("\n").length, 1);
    return reply;
  };
  const close = async () => { fs.rmSync(home, { recursive: true, force: true }); };
  return { home, userDataDir, workspace, output, invoke, close };
}

const entry = ({ value, label = "Deployment key", provider = "vercel", id, expectedRevision = null }: {
  value: string; label?: string; provider?: string; id?: string; expectedRevision?: number | null;
}) => ({
  kind: "vendor", label, provider, id, expectedRevision,
  meta: { credentialType: "vendor", worksFor: [provider] }, payload: { vendorId: provider, token: value },
});

/** No production code writes an owner store any more, so the test writes one with the vault directly:
 * WAL, ledger 0000, sealed Tovu-owned entries under owner.key, optional grants to site folders.
 */
async function legacyOwnerStore({ userDataDir, entries, grants = [] }: {
  userDataDir: string; entries: ReturnType<typeof entry>[]; grants?: { entryIndex: number; site: string }[];
}) {
  const filePath = path.join(userDataDir, "owner.db"), keyFilePath = path.join(userDataDir, "owner.key");
  generateFileSiteKey({ keyFilePath });
  const kernel = openSqliteFileKernel<unknown>({ filePath, open: openNativeSqlite });
  const saved: VaultSummary[] = [];
  try {
    await kernel.query(sql`PRAGMA journal_mode = WAL`);
    await runMigrations(kernel, ownerStoreMigrations, { ledgerTable: OWNER_STORE_LEDGER, appName: "owner store" });
    const keyring = new EnvOrFileKeyring({ env: { read: () => undefined }, envVarName: "OWNER_STORE_KEY",
      keyFilePath, hkdfSalt: "jini-owner-store-v1", allowFileFallback: true, allowFileAutoGenerate: false });
    const registry = createTovuVaultKinds({ policy: { validateMeta: ({ meta }) => meta,
      legacyPublishCredential: () => undefined, tokenField: () => undefined } });
    const vault = new SecretsVaultService({ repo: new SqlSecretsVaultRepo({ kernel: kernel as never }), keyring,
      sealer: new AesGcmSecretSealer({ keyring }), metaParsers: registry.metaParsers, authorize: async () => {},
      now: () => new Date().toISOString(), newId: () => randomUUID() });
    for (const { kind, label, provider, meta, payload } of entries) {
      const input = { kind: kind as "vendor", ownerKey: "tovu", binding: null, label, provider, meta, payload, expectedRevision: null };
      saved.push(await vault.put({ ...input, ...ownerContext(input) }));
    }
    for (const grant of grants) {
      await kernel.execute(sql`INSERT INTO owner_grants (entry_id, consumer_id, created_at) VALUES (${saved[grant.entryIndex]!.id}, ${grant.site}, ${new Date().toISOString()})`);
    }
  } finally { await kernel.close(); }
  return { filePath, keyFilePath, saved };
}

const digest = (filePath: string) => createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");

// Before: listed deepEqual'd { entries: [metadata], grants: [] }; list no longer reads or returns legacy grants.
test('desktop project saves and inventory share project_keys_list without opening owner.db or attaching', async () => {
  const f = await fixture();
  const value = ['fixture', 'project', String(314)].join('-');
  try {
    const saved = await f.invoke({ action: 'put', request: { store: 'project', entry: entry({ value }) } });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    const metadata = saved.data.entry as OwnerStoreEntry;
    const listed = await f.invoke({ action: 'list', request: { store: 'project' } });
    assert.deepEqual(listed, { version: 1, ok: true, action: 'list', data: { entries: [metadata] } });
    assert.equal(fs.existsSync(path.join(f.userDataDir, 'owner.db')), false);
    assert.equal(fs.existsSync(path.join(f.userDataDir, 'owner.key')), false);
    const workspace = createSitesWorkspace({}, { homeDir: f.home, cwd: f.home, env: {}, sourceRoots: [], appDataDir: f.userDataDir });
    const project = await openProjectStore({ sitesHome: workspace.home({}), home: f.home, appDataDir: f.userDataDir });
    try {
      const keys = createProjectKeys({ vault: project.vault.repo, attachments: project.attachments, transaction: project.transaction,
        siteId: 'first', siteName: 'First', providerUsage: async () => assert.fail("custom keys have no provider usage"), reapply: async () => 'now' });
      assert.deepEqual(await keys.list({}), [{ keyId: metadata.id, name: 'Deployment key', kind: 'vendor', usedByThisSite: false, usedBy: [] }]);
      assert.deepEqual(await project.attachments.usersOf({ keyId: metadata.id }), []);
      await keys.use({ keyId: metadata.id, use: true });
      const replacement = await f.invoke({ action: 'put', request: { store: 'project', entry: entry({ value: `${value}-replacement`, id: metadata.id, expectedRevision: metadata.revision }) } });
      assert.equal(replacement.ok, true);
      assert.deepEqual(await project.attachments.usersOf({ keyId: metadata.id }), [{ siteId: 'first', siteName: 'First' }]);
    } finally { project.close({}); }
    assert.equal(f.output.join('').includes(value), false);
  } finally { await f.close(); }
});

test("status and import on a profile without owner.db report none/empty and create no owner file", async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await f.invoke({ action: "status" }), { version: 1, ok: true, action: "status", data: { legacy: "none", entries: 0, grants: 0 } });
    assert.deepEqual(await f.invoke({ action: "import", request: { source: "owner-store", apply: true } }),
      { version: 1, ok: true, action: "import", data: { applied: false, items: [], pending: [] } });
    for (const file of ["owner.db", "owner.db-wal", "owner.db-shm", "owner.key"]) assert.equal(fs.existsSync(path.join(f.userDataDir, file)), false, file);
  } finally { await f.close(); }
});

test("an empty legacy store (0 entries, 0 grants) reports empty and the CLI leaves deleting it to the desktop", async () => {
  const f = await fixture();
  try {
    const store = await legacyOwnerStore({ userDataDir: f.userDataDir, entries: [] });
    const before = digest(store.filePath);
    assert.deepEqual(await f.invoke({ action: "status" }), { version: 1, ok: true, action: "status", data: { legacy: "empty", entries: 0, grants: 0 } });
    assert.equal(digest(store.filePath), before);
    assert.equal(fs.existsSync(store.keyFilePath), true);
  } finally { await f.close(); }
});

test("a legacy store imports only on apply, non-default, reports site copies, and is never modified", async () => {
  const f = await fixture();
  const values = ["legacy-deploy-secret-1234567890", "legacy-mail-secret-1234567890"];
  const site = path.join(f.home, "blog");
  try {
    const store = await legacyOwnerStore({ userDataDir: f.userDataDir, grants: [{ entryIndex: 0, site }],
      entries: [entry({ value: values[0]! }), entry({ value: values[1]!, label: "Mail key", provider: "resend" })] });
    const before = { db: digest(store.filePath), key: fs.readFileSync(store.keyFilePath, "utf8") };
    const status = await f.invoke({ action: "status" });
    assert.deepEqual(status, { version: 1, ok: true, action: "status", data: { legacy: "available", entries: 2, grants: 1 } });
    const item = (index: number, status: string) => ({ id: store.saved[index]!.id, label: store.saved[index]!.label, kind: "vendor",
      provider: store.saved[index]!.provider, status });
    const byId = (items: unknown) => [...(items as { id: string }[])].sort((a, b) => a.id.localeCompare(b.id));
    const dryRun = await f.invoke({ action: "import", request: { source: "owner-store", apply: false } });
    assert.ok(dryRun.ok);
    assert.equal(dryRun.data.applied, false);
    assert.deepEqual(byId(dryRun.data.items), byId([item(0, "new"), item(1, "new")]));
    assert.deepEqual(dryRun.data.pending, [{ entryId: store.saved[0]!.id, site, reason: "keeps-copy" }]);
    const empty = await f.invoke({ action: "list", request: { store: "project" } });
    assert.ok(empty.ok);
    assert.deepEqual(empty.data.entries, [], "a dry run writes nothing");
    // Before: apply took no digest. An apply now names the dry run it confirms.
    const applied = await f.invoke({ action: "import", request: { source: "owner-store", apply: true, expectedDigest: dryRun.data.sourceDigest } });
    assert.ok(applied.ok);
    assert.equal(applied.data.applied, true);
    assert.deepEqual(byId(applied.data.items), byId([item(0, "imported"), item(1, "imported")]));
    const listed = await f.invoke({ action: "list", request: { store: "project" } });
    assert.ok(listed.ok);
    const entries = listed.data.entries as OwnerStoreEntry[];
    assert.deepEqual(entries.map(row => row.id).sort(), store.saved.map(row => row.id).sort(), "imported rows keep their ids");
    assert.ok(entries.every(row => row.isDefault === false), "an import never makes or moves a default");
    const again = await f.invoke({ action: "import", request: { source: "owner-store", apply: false } });
    assert.ok(again.ok);
    assert.deepEqual(byId(again.data.items), byId([item(0, "already-imported"), item(1, "already-imported")]));
    assert.deepEqual(await f.invoke({ action: "status" }), { version: 1, ok: true, action: "status", data: { legacy: "settled", entries: 2, grants: 1 } });
    assert.equal(digest(store.filePath), before.db, "owner.db is only read");
    assert.equal(fs.readFileSync(store.keyFilePath, "utf8"), before.key);
    for (const value of values) assert.equal(f.output.join("").includes(value), false);
  } finally { await f.close(); }
});

test("an import whose label is already a project key reports label-taken and writes nothing", async () => {
  const f = await fixture();
  try {
    const project = await f.invoke({ action: "put", request: { store: "project", entry: entry({ value: "project-secret-1234567890" }) } });
    assert.ok(project.ok);
    const store = await legacyOwnerStore({ userDataDir: f.userDataDir, entries: [entry({ value: "legacy-secret-1234567890" })] });
    const dryRun = await f.invoke({ action: "import", request: { source: "owner-store", apply: false } });
    assert.ok(dryRun.ok);
    const applied = await f.invoke({ action: "import", request: { source: "owner-store", apply: true, expectedDigest: dryRun.data.sourceDigest } });
    assert.ok(applied.ok);
    assert.deepEqual(applied.data, { applied: false, pending: [], sourceDigest: dryRun.data.sourceDigest, items: [{ id: store.saved[0]!.id, label: "Deployment key", kind: "vendor",
      provider: "vercel", status: "conflict", reason: "label-taken" }] });
    const listed = await f.invoke({ action: "list", request: { store: "project" } });
    assert.ok(listed.ok);
    assert.deepEqual(listed.data.entries, [project.data.entry]);
  } finally { await f.close(); }
});

test("an apply is bound to the dry run the user confirmed: a source replaced meanwhile, or no digest, is refused and writes nothing", async () => {
  const f = await fixture();
  try {
    await legacyOwnerStore({ userDataDir: f.userDataDir, entries: [entry({ value: "reviewed-secret-1234567890" })] });
    const dryRun = await f.invoke({ action: "import", request: { source: "owner-store", apply: false } });
    assert.ok(dryRun.ok);
    assert.match(String(dryRun.data.sourceDigest), /^[0-9a-f]{64}$/);
    // Another profile's store (its own owner.key) replaces this one while the confirmation is open.
    const other = path.join(f.home, "other-profile");
    fs.mkdirSync(other);
    await legacyOwnerStore({ userDataDir: other, entries: [entry({ value: "unreviewed-secret-1234567890", label: "Swapped key" })] });
    for (const name of ["owner.db-wal", "owner.db-shm"]) fs.rmSync(path.join(f.userDataDir, name), { force: true });
    for (const name of ["owner.db", "owner.key"]) fs.copyFileSync(path.join(other, name), path.join(f.userDataDir, name));
    // In a child with a hard deadline: with the digest check gone, the apply ran into the swapped store
    // and hung for minutes instead of failing (Codex check 2026-10-27). A regression now fails in seconds.
    for (const request of [{ expectedDigest: dryRun.data.sourceDigest }, {}]) {
      const applied = ownerStoreInChild({ home: f.home, action: "import", request: { userDataDir: f.userDataDir, source: "owner-store", apply: true, ...request } });
      assert.equal(applied.signal, null, "the apply finishes on its own, never killed at the deadline");
      assert.equal(applied.status, 1);
      assert.equal(JSON.parse(applied.stdout).error.code, "source-changed");
    }
    const listed = await f.invoke({ action: "list", request: { store: "project" } });
    assert.ok(listed.ok);
    assert.deepEqual(listed.data.entries, [], "nothing unreviewed is imported");
  } finally { await f.close(); }
});

// Before: 'missing owner.key with saved credentials requires recovery and never generates a replacement'
// (the store was created by put, and status opened it). Now the store is written by the fixture,
// status reads it without the key, and the import is what needs (and refuses without) the key.
test("missing owner.key with saved credentials requires recovery and never generates a replacement", async () => {
  const f = await fixture();
  try {
    const store = await legacyOwnerStore({ userDataDir: f.userDataDir, entries: [entry({ value: "recoverable-secret-1234567890" })] });
    fs.unlinkSync(store.keyFilePath);
    const status = await f.invoke({ action: "status" });
    assert.ok(status.ok);
    assert.equal(status.data.legacy, "available", "a store holding keys still says so when it cannot be planned");
    const imported = await f.invoke({ action: "import", request: { source: "owner-store", apply: false } });
    assert.ok(!imported.ok);
    assert.equal(imported.error.code, "recovery-required");
    assert.equal(fs.existsSync(store.keyFilePath), false);
  } finally { await f.close(); }
});

// Before: also refused a traversal `--site` for sync; sync is gone, so the backup path is checked instead.
test("relative and traversal paths are refused before any owner file is created or read", async () => {
  const f = await fixture();
  try {
    // path.join would normalize ".." away; the desktop could send it raw.
    for (const profile of ["profile", `${f.home}${path.sep}x${path.sep}..${path.sep}escaped`]) {
      const reply = await f.invoke({ action: "status", profile });
      assert.ok(!reply.ok);
      assert.equal(reply.error.code, "invalid-input");
    }
    assert.equal(fs.existsSync(path.join(f.home, "escaped")), false);
    for (const filePath of ["shared.tovu-owner-backup", `${f.home}${path.sep}x${path.sep}..${path.sep}shared.tovu-owner-backup`, path.join(f.home, "shared.json")]) {
      const reply = await f.invoke({ action: "import", request: { source: "backup", apply: false, filePath, passphrase: "unused passphrase" } });
      assert.ok(!reply.ok);
      assert.equal(reply.error.code, "invalid-input");
    }
  } finally { await f.close(); }
});

// Before: 'encrypted export restores only into an empty store and never reactivates grants'. Export
// and restore are gone; a backup is now only read by the import, which Jini's backup tests cover
// for real envelopes. Here: an empty backup changes nothing; a damaged one is refused privately.
test("a backup import never moves or rewrites the file; empty imports nothing and damaged is refused", async () => {
  const f = await fixture();
  const passphrase = "backup passphrase remains private";
  try {
    const empty = path.join(f.home, "empty.tovu-owner-backup");
    fs.writeFileSync(empty, "");
    assert.deepEqual(await f.invoke({ action: "import", request: { source: "backup", apply: true, filePath: empty, passphrase } }),
      { version: 1, ok: true, action: "import", data: { applied: false, items: [], pending: [] } });
    const damaged = path.join(f.home, "damaged.tovu-owner-backup");
    fs.writeFileSync(damaged, `{"not":"an envelope ${passphrase}"}`);
    const refused = await f.invoke({ action: "import", request: { source: "backup", apply: true, filePath: damaged, passphrase } });
    assert.ok(!refused.ok);
    assert.equal(fs.readFileSync(damaged, "utf8"), `{"not":"an envelope ${passphrase}"}`);
    assert.equal(fs.readFileSync(empty, "utf8"), "");
    const listed = await f.invoke({ action: "list", request: { store: "project" } });
    assert.ok(listed.ok);
    assert.deepEqual(listed.data.entries, []);
    assert.ok(!f.output.join("").includes(passphrase));
    assert.equal(fs.existsSync(path.join(f.userDataDir, "owner.db")), false);
  } finally { await f.close(); }
});

/** The registered `tovu owner-store <action> --json` in a child process, killed (SIGKILL) after 30 s. */
function ownerStoreInChild(required: { home: string; action: OwnerStoreAction; input?: string; request?: Record<string, unknown> }) {
  const { home } = required;
  const args = ["--import", "tsx", path.resolve(import.meta.dirname, "../../main.ts"), "owner-store", required.action, "--json"];
  const result = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL",
    input: required.input ?? JSON.stringify(required.request),
    env: { ...childProcessCoverageEnv(path.join(home, "child-coverage")), HOME: home, USERPROFILE: home, TOVU_DESKTOP_USER_DATA_DIR: home,
      APPDATA: path.join(home, "Roaming"), XDG_CONFIG_HOME: home, XDG_DATA_HOME: home } });
  return { ...result, args };
}

test("the registered CLI consumes secrets only on stdin and sanitizes malformed JSON", () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-owner-process-")));
  const secret = "must-never-appear-in-a-parser-error-12345";
  try {
    const { args, ...result } = ownerStoreInChild({ home, action: "put", input: `{"userDataDir":${JSON.stringify(home)},"entry":{"payload":"${secret}"` });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.trim().split("\n").length, 1);
    assert.equal(JSON.parse(result.stdout).error.code, "invalid-input");
    assert.ok(!args.join(" ").includes(secret));
    assert.ok(!result.stdout.includes(secret));
    assert.ok(!result.stderr.includes(secret));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});


test("Shared Keys lists custom and provider rows, replaces them without losing metadata, and deletes only unused rows", async () => {
  const f = await fixture();
  try {
    const custom = { kind: "vendor", label: "Custom API", provider: null, expectedRevision: null,
      meta: { credentialType: "custom", worksFor: ["github"], category: "source-control", baseUrl: "https://api.github.com", additionalHosts: [], username: null }, payload: { token: "custom-fixture-123456" } };
    const saved = await f.invoke({ action: "put", request: { entry: custom } });
    assert.ok(saved.ok);
    const row = saved.data.entry as OwnerStoreEntry;
    const changed = await f.invoke({ action: "put", request: { entry: { ...custom, id: row.id, expectedRevision: row.revision, payload: { token: "rotated-fixture-123456" } } } });
    assert.ok(changed.ok);
    const provider = await f.invoke({ action: "put", request: { entry: { kind: "api-connection", id: "plugin-state:obs:provider.config", label: "Provider", provider: null, expectedRevision: null, meta: { credentialFormat: "agent-plugin-state" }, payload: { value: { settings: { endpoint: "https://example.test" }, secrets: { token: "provider-fixture" } } } } } });
    assert.ok(provider.ok);
    const listed = await f.invoke({ action: "list" });
    assert.ok(listed.ok);
    assert.equal((listed.data.entries as OwnerStoreEntry[]).length, 2);
    const store = await openProjectStore({ sitesHome: path.join(f.home, "sites"), home: f.home, appDataDir: f.userDataDir });
    await store.attachments.attach({ siteId: "site-a", siteName: "A", keyId: row.id });
    store.close({});
    const blocked = await f.invoke({ action: "delete", request: { id: row.id, expectedRevision: row.revision + 1 } });
    assert.deepEqual(blocked, { version: 1, action: "delete", ok: false, error: { code: "key-in-use",
      message: "This key is still granted to a site. Revoke its site grants before deleting it. Details: P25_KEY_IN_USE; secret values omitted." } });
    const reopened = await openProjectStore({ sitesHome: path.join(f.home, "sites"), home: f.home, appDataDir: f.userDataDir });
    assert.deepEqual(await reopened.attachments.usersOf({ keyId: row.id }), [{ siteId: "site-a", siteName: "A" }]);
    await reopened.attachments.detach({ siteId: "site-a", keyId: row.id });
    reopened.close({});
    const removed = await f.invoke({ action: "delete", request: { id: row.id, expectedRevision: row.revision + 1 } });
    assert.ok(removed.ok);
  } finally { await f.close(); }
});

test('owner shared OAuth disconnect reviews real SQLite grants, rejects stale approval, and keeps tokens disabled for retry', async () => {
  const { createSharedOAuthOwnerStorage } = await import('#src/features/api-connections/shared-owner');
  const { deriveApiConnectionKey } = await import('@jini-ai/integrations/api-connections');
  const f = await fixture();
  try {
    const workspace = createSitesWorkspace({}, { homeDir: f.home, cwd: f.home, env: {}, sourceRoots: [], appDataDir: f.userDataDir });
    const project = await openProjectStore({ sitesHome: workspace.home({}), home: f.home, appDataDir: f.userDataDir });
    try {
      const clock = { nowMs: () => Date.now() };
      const storage = createSharedOAuthOwnerStorage({ scope: project.vault, clock });
      const credentialId = deriveApiConnectionKey({ workspaceId: 'project', pluginId: 'mail', connectionId: 'account' });
      const descriptor = { pluginId: 'mail', connectionId: 'account', label: 'Shared mail', authorizationEndpoint: 'https://auth.example/authorize',
        tokenEndpoint: 'https://auth.example/token', authorizationParams: { public: {}, confidential: {} }, forceConsentParams: {}, startParams: [], callbackFields: [] };
      const context = { credentialId, identity: { pluginId: 'mail', connectionId: 'account', clientId: 'issuing-client', tokenEndpoint: descriptor.tokenEndpoint },
        descriptor, client: { clientId: 'issuing-client', clientSecret: 'private-issuing-secret', authMethod: 'client_secret_post' as const }, clientKind: 'public' as const };
      await storage.saveContext({ credentialId, context });
      await storage.records.compareAndSet({ key: credentialId, expectedRevision: 0, record: { key: credentialId, workspaceId: 'project', pluginId: 'mail', connectionId: 'account',
        status: 'connected', revision: 1, generation: 1, account: { accountId: 'account-a', displayName: 'Person' }, grantedScopes: ['read'], staged: null, revocationFailure: null, updatedAt: new Date().toISOString() } });
      const tokens = storage.tokensFor({ context });
      await tokens.install({ key: credentialId, generation: 1, tokens: { accessToken: 'private-shared-access', refreshToken: 'private-shared-refresh', tokenType: 'Bearer', scopes: ['read'], expiresAt: new Date(clock.nowMs() + 60000).toISOString() } });
      assert.deepEqual(await f.invoke({ action: 'delete', request: { id: credentialId, expectedRevision: 1 } }), {
        version: 1, action: 'delete', ok: false, error: { code: 'connection-action-required',
          message: 'Disconnect this shared connection from every site on this Mac before removing its saved sign-in.' },
      });
      assert.equal((await tokens.load({ key: credentialId }))?.accessToken, 'private-shared-access');
      await project.attachments.attach({ siteId: 'site-a', siteName: 'Site A', keyId: credentialId });
      await project.attachments.attach({ siteId: 'site-b', siteName: 'Site B', keyId: credentialId });
      const listed = await f.invoke({ action: 'list' });
      assert.equal(listed.ok, true);
      if (!listed.ok) return;
      const shared = (listed.data.entries as OwnerStoreEntry[]).find(row => row.id === credentialId)!;
      assert.equal(shared.sharedOAuth, true);
      assert.deepEqual(shared.usedBy, ['Site A', 'Site B']);
      const dry = await f.invoke({ action: 'disconnect', request: { id: credentialId, expectedRevision: shared.revision, apply: false } });
      assert.equal(dry.ok, true);
      if (!dry.ok) return;
      assert.deepEqual(dry.data.sites, ['Site A', 'Site B']);
      assert.deepEqual(await f.invoke({ action: 'disconnect', request: { id: credentialId, expectedRevision: shared.revision + 1, apply: false } }), {
        version: 1, action: 'disconnect', ok: false, error: { code: 'source-changed',
          message: 'This shared connection or its site grants changed. Review the disconnect confirmation again.' },
      });
      assert.equal((await storage.records.read({ key: credentialId }))?.status, 'connected');
      await project.attachments.attach({ siteId: 'site-c', siteName: 'Site C', keyId: credentialId });
      const stale = await f.invoke({ action: 'disconnect', request: { id: credentialId, expectedRevision: shared.revision, apply: true, expectedDigest: dry.data.sourceDigest } });
      assert.ok(!stale.ok && stale.error.code === 'source-changed');
      assert.equal((await storage.records.read({ key: credentialId }))?.status, 'connected');
      const reviewed = await f.invoke({ action: 'disconnect', request: { id: credentialId, expectedRevision: shared.revision, apply: false } });
      assert.equal(reviewed.ok, true);
      if (!reviewed.ok) return;
      const result = await f.invoke({ action: 'disconnect', request: { id: credentialId, expectedRevision: shared.revision, apply: true, expectedDigest: reviewed.data.sourceDigest } });
      assert.ok(result.ok && result.data.applied === true && result.data.remoteRevocation === 'pending');
      assert.deepEqual(await project.attachments.usersOf({ keyId: credentialId }), []);
      assert.equal((await storage.records.read({ key: credentialId }))?.generation, 2);
      assert.equal(await tokens.load({ key: credentialId }), null);
      assert.equal((await tokens.loadForRevocation({ key: credentialId }))?.refreshToken, 'private-shared-refresh');
      assert.equal(f.output.join('').includes('private-shared'), false);
      assert.equal(f.output.join('').includes('private-issuing'), false);
    } finally { project.close({}); }
  } finally { await f.close(); }
});

for (const [name, patch] of [
  ["unknown entry field", { privateOption: "canary" }],
  ["non-object payload", { payload: [] }],
  ["non-object metadata", { meta: null }],
  ["non-string label", { label: 7 }],
  ["blank label", { label: "  " }],
  ["NUL in label", { label: "unsafe\0label" }],
  ["missing provider", { provider: undefined }],
  ["unsupported kind", { kind: "not-a-kind" }],
  ["non-copyable kind", { kind: "personal-execution" }],
  ["private provider state", { kind: "api-connection", id: "internal-record" }],
  ["revision without id", { expectedRevision: 1 }],
  ["fractional revision", { id: "missing-key", expectedRevision: 1.5 }],
  ["zero revision", { id: "missing-key", expectedRevision: 0 }],
  ["string revision", { id: "missing-key", expectedRevision: "1" }],
] as const) {
  test(`Shared Keys refuses ${name} without adding a project key`, async t => {
    const f = await fixture(); t.after(f.close);
    const candidate = { ...entry({ value: "private-validation-canary" }), ...patch };
    assert.deepEqual(await f.invoke({ action: "put", request: { entry: candidate } }), {
      version: 1, ok: false, action: "put", error: { code: "invalid-input", message: "Provide a valid owner-store JSON request on stdin." },
    });
    assert.deepEqual(await f.invoke({ action: "list" }), { version: 1, ok: true, action: "list", data: { entries: [] } });
    assert.equal(f.output.join("").includes("private-validation-canary"), false);
  });
}

for (const [action, request] of [
  ["import", { source: "owner-store", apply: "false" }],
  ["import", { source: "unrecognised", apply: false }],
  ["import", { source: "owner-store", apply: false, filePath: "/unused" }],
  ["import", { source: "owner-store", apply: false, passphrase: "canary" }],
  ["import", { source: "backup", apply: false, filePath: "/unused.tovu-owner-backup", passphrase: "" }],
  ["disconnect", { id: "unused", expectedRevision: 1, apply: "false" }],
  ["delete", { id: "unused", expectedRevision: -1 }],
  ["delete", { id: "", expectedRevision: 1 }],
] as const) {
  test(`Shared Keys rejects malformed ${action} request ${JSON.stringify(request)}`, async t => {
    const f = await fixture(); t.after(f.close);
    assert.deepEqual(await f.invoke({ action, request }), { version: 1, ok: false, action,
      error: { code: "invalid-input", message: "Provide a valid owner-store JSON request on stdin." },
    });
    assert.equal(fs.existsSync(path.join(f.userDataDir, "owner.db")), false);
    assert.deepEqual(await f.invoke({ action: "list" }), { version: 1, ok: true, action: "list", data: { entries: [] } });
  });
}

test("Shared Keys defaults a missing kind to vendor and a missing workspace to the selected profile", async t => {
  const f = await fixture(); t.after(f.close);
  const { kind: _kind, ...vendor } = entry({ value: "default-kind-private-value" });
  const output: string[] = [];
  const saved = await runOwnerStoreCommand({ action: "put" }, { home: f.home,
    readRequest: async () => JSON.stringify({ userDataDir: f.userDataDir, entry: vendor }),
    output: line => { output.push(line); }, setExitCode: code => assert.fail(`unexpected exit ${code}`),
  });
  assert.ok(saved.ok);
  const metadata = saved.data.entry as OwnerStoreEntry;
  assert.equal(metadata.kind, "vendor");
  assert.deepEqual(await f.invoke({ action: "list" }), { version: 1, ok: true, action: "list", data: { entries: [metadata] } });
  assert.deepEqual(output, [`${JSON.stringify(saved)}\n`]);
  assert.equal(output[0]!.includes("default-kind-private-value"), false);
});

test("Shared Keys returns false for a missing delete and a fixed conflict for a missing replacement", async t => {
  const f = await fixture(); t.after(f.close);
  assert.deepEqual(await f.invoke({ action: "delete", request: { id: "missing", expectedRevision: 1 } }), {
    version: 1, ok: true, action: "delete", data: { removed: false },
  });
  assert.deepEqual(await f.invoke({ action: "put", request: { entry: entry({ value: "private-conflict", id: "missing", expectedRevision: 1 }) } }), {
    version: 1, ok: false, action: "put", error: { code: "conflict",
      message: "Shared Keys could not save or remove this entry. Refresh the key list and submit its secure form again. Details: OWNER_STORE_VAULT_CONFLICT; secret values omitted." },
  });
  assert.deepEqual(await f.invoke({ action: "list" }), { version: 1, ok: true, action: "list", data: { entries: [] } });
});

test("provider replacement merges secrets while preserving saved settings, metadata and label", async t => {
  const f = await fixture(); t.after(f.close);
  const id = "plugin-state:obs:provider.config";
  const original = { kind: "api-connection", id, label: "Saved provider", provider: null, expectedRevision: null,
    meta: { credentialFormat: "agent-plugin-state" }, payload: { value: {
      settings: { endpoint: "https://provider.fixture.test", enabled: false }, secrets: { token: "old-token", companion: "kept-secret" },
    } },
  };
  const saved = await f.invoke({ action: "put", request: { entry: original } });
  assert.ok(saved.ok);
  const metadata = saved.data.entry as OwnerStoreEntry;
  const replaced = await f.invoke({ action: "put", request: { entry: { ...original, expectedRevision: metadata.revision,
    label: "Ignored new label", payload: { secrets: { token: "rotated-token" } },
  } } });
  assert.ok(replaced.ok);
  assert.deepEqual(replaced.data.entry, { ...metadata, revision: metadata.revision + 1 });
  const store = await openProjectStore({ sitesHome: f.workspace.home({}), home: f.home, appDataDir: f.userDataDir });
  try {
    const vault = new SecretsVaultService({ ...store.vault, metaParsers: createTovuVaultKinds({ policy: {
      validateMeta: ({ meta }) => meta, legacyPublishCredential: () => undefined, tokenField: () => undefined,
    } }).metaParsers, authorize: async () => {}, now: () => "2026-11-30T00:00:00.000Z", newId: () => id });
    const read = await vault.get({ workspaceId: store.vault.workspaceId, id, kind: "api-connection", ownerKey: "tovu", principalId: null, binding: null });
    assert.deepEqual(read?.payload, { value: { settings: { endpoint: "https://provider.fixture.test", enabled: false },
      secrets: { token: "rotated-token", companion: "kept-secret" } } });
  } finally { store.close({}); }
});

/** The real vault without owner-window filtering, for seeding and independently reading records. */
async function openFixtureVault({ fixture: f }: { fixture: Awaited<ReturnType<typeof fixture>> }, _optional = {}) {
  const store = await openProjectStore({ sitesHome: f.workspace.home({}), home: f.home, appDataDir: f.userDataDir });
  const registry = createTovuVaultKinds({ policy: { validateMeta: ({ meta }) => meta,
    legacyPublishCredential: () => undefined, tokenField: () => undefined } });
  const vault = new SecretsVaultService({ ...store.vault, metaParsers: registry.metaParsers, authorize: async () => {},
    now: () => "2026-11-30T00:00:00.000Z", newId: () => "fixture-id" });
  return { store, vault };
}

test("private API state is absent from Shared Keys inventory and cannot be deleted through its CLI", async t => {
  const f = await fixture(); t.after(f.close);
  const { store, vault } = await openFixtureVault({ fixture: f });
  try {
    const context = { workspaceId: store.vault.workspaceId, kind: "api-connection" as const, ownerKey: "tovu", principalId: null, binding: null };
    const saved = await vault.put({ ...context, id: "internal-state", expectedRevision: null, label: "Internal state", provider: null,
      meta: { credentialFormat: "agent-plugin-state" }, payload: { value: { internal: true } },
    });
    assert.deepEqual(await f.invoke({ action: "list" }), { version: 1, ok: true, action: "list", data: { entries: [] } });
    assert.deepEqual(await f.invoke({ action: "delete", request: { id: saved.id, expectedRevision: saved.revision } }), {
      version: 1, ok: false, action: "delete", error: { code: "invalid-input", message: "Provide a valid owner-store JSON request on stdin." },
    });
    assert.deepEqual((await vault.get({ ...context, id: saved.id }))?.payload, { value: { internal: true } });
  } finally { store.close({}); }
});

test("provider replacement refuses non-string secrets and leaves the previous encrypted payload intact", async t => {
  const f = await fixture(); t.after(f.close);
  const original = { id: "plugin-state:obs:provider.config", kind: "api-connection", expectedRevision: null, label: "Provider", provider: null,
    meta: { credentialFormat: "agent-plugin-state" }, payload: { value: { settings: { enabled: true }, secrets: { token: "original-private-token" } } },
  };
  const saved = await f.invoke({ action: "put", request: { entry: original } });
  assert.ok(saved.ok);
  const row = saved.data.entry as OwnerStoreEntry;
  assert.deepEqual(await f.invoke({ action: "put", request: { entry: { ...original, expectedRevision: row.revision,
    payload: { secrets: { token: 7 } },
  } } }), { version: 1, ok: false, action: "put", error: { code: "invalid-input", message: "Provide a valid owner-store JSON request on stdin." } });
  const { store, vault } = await openFixtureVault({ fixture: f });
  try {
    const read = await vault.get({ workspaceId: store.vault.workspaceId, kind: "api-connection", ownerKey: "tovu", principalId: null, binding: null, id: row.id });
    assert.equal(read?.summary.revision, row.revision);
    assert.deepEqual(read?.payload, original.payload);
  } finally { store.close({}); }
});

test("owner-store default home resolves inside the isolated test profile", async t => {
  const profile = fs.mkdtempSync(path.join(os.homedir(), "owner-default-home-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const output: string[] = [];
  const reply = await runOwnerStoreCommand({ action: "list" }, {
    readRequest: async () => JSON.stringify({ userDataDir: profile }),
    output: line => { output.push(line); }, setExitCode: code => assert.fail(`unexpected exit ${code}`),
  });
  assert.deepEqual(reply, { version: 1, ok: true, action: "list", data: { entries: [] } });
  assert.deepEqual(output, [`${JSON.stringify(reply)}\n`]);
  assert.equal(fs.existsSync(path.join(profile, "owner.db")), false);
});

test("Shared Keys retains custom-kind keys in inventory and deletes them without changing other keys", async t => {
  const f = await fixture(); t.after(f.close);
  const custom = { kind: "custom", label: "Legacy custom", provider: null, expectedRevision: null,
    meta: { credentialType: "custom", worksFor: ["fixture-api"], category: "source-control",
      baseUrl: "https://custom.fixture.test", additionalHosts: [], username: null }, payload: { token: "custom-private-token" },
  };
  const saved = await f.invoke({ action: "put", request: { entry: custom } });
  assert.ok(saved.ok);
  const row = saved.data.entry as OwnerStoreEntry;
  assert.equal(row.kind, "custom");
  assert.deepEqual(row.worksFor, ["fixture-api"]);
  const other = await f.invoke({ action: "put", request: { entry: entry({ value: "other-private-token" }) } });
  assert.ok(other.ok);
  const listed = await f.invoke({ action: "list" });
  assert.ok(listed.ok);
  assert.deepEqual(new Set((listed.data.entries as OwnerStoreEntry[]).map(value => value.id)), new Set([row.id, (other.data.entry as OwnerStoreEntry).id]));
  assert.deepEqual(await f.invoke({ action: "delete", request: { id: row.id, expectedRevision: row.revision } }), {
    version: 1, ok: true, action: "delete", data: { removed: true },
  });
  assert.deepEqual(await f.invoke({ action: "list" }), { version: 1, ok: true, action: "list", data: { entries: [other.data.entry] } });
  assert.equal(f.output.join("").includes("custom-private-token"), false);
});

test("replacing an unconfigured provider refuses to invent settings and leaves its payload empty", async t => {
  const f = await fixture(); t.after(f.close);
  const { store, vault } = await openFixtureVault({ fixture: f });
  try {
    const context = { workspaceId: store.vault.workspaceId, kind: "api-connection" as const, ownerKey: "tovu", principalId: null, binding: null };
    const id = "plugin-state:obs:provider.config";
    const saved = await vault.put({ ...context, id, expectedRevision: null, label: "Unconfigured provider", provider: null,
      meta: { credentialFormat: "agent-plugin-state" }, payload: null,
    });
    assert.equal(saved.configured, false);
    assert.deepEqual(await f.invoke({ action: "put", request: { entry: { id, kind: "api-connection", label: "Unconfigured provider", provider: null,
      expectedRevision: saved.revision, meta: { credentialFormat: "agent-plugin-state" }, payload: { secrets: { token: "private-new-token" } },
    } } }), { version: 1, ok: false, action: "put", error: { code: "invalid-input", message: "Provide a valid owner-store JSON request on stdin." } });
    const read = await vault.get({ ...context, id });
    assert.equal(read?.summary.revision, saved.revision);
    assert.equal(read?.payload, null);
    assert.equal(f.output.join("").includes("private-new-token"), false);
  } finally { store.close({}); }
});
