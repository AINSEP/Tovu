import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { sql } from "kysely";
import { createSealedMfaSecrets } from "@jini-ai/user-management/server";

import { buildVaultAad } from "@jini-ai/platform/secrets/credential-sets";
import { secretSealerContractViolations } from "@jini-ai/platform/secrets/testing";
import { type VaultRecord } from "@jini-ai/core/contracts/vault";
import { vaultRepo } from "#src/platform/db/__tests__/vault-credential.fixture";
import { FixedSiteKeyKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { installSiteKey, mintSiteKeyHex } from "#src/server/runtime/composition/site-key-write-bindings";
import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import type { ContentKernel } from "#src/platform/db/content-kernel";
import { seedPrincipals } from "#src/platform/db/kernel/__tests__/content-seeds";
import { openSqliteFileKernel } from "#src/platform/db/kernel/drivers/sqlite";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { CONTENT_DB_FILENAME } from "#src/platform/site-dir/layout";
import { buildMediaProviderCredentialAad } from "@jini-ai/platform/secrets/legacy-codecs";
import { applyPendingAgentPluginTokens, sealPendingAgentPluginTokensForNewSite } from "../pending-agent-plugin-tokens.js";
import { siteKeyRecovery } from "../site-key-recovery.js";
import { readSealedConnectionString, writeSealedConnectionString } from "../storage-secret.js";

/**
 * @file The admin Site key route's recovery services (`site-key-recovery.ts`) against a real site
 * directory: a real `content.db` holding one sealed media key, and a real `.storage-secret.json`.
 * Covers the three store sources (the running site's kernel, the site's own file, no database yet),
 * the storage secret's absent/opens/locked states, and resealing every store onto a new key.
 */

const WS = "ws-site-key";
const A = mintSiteKeyHex();
const B = mintSiteKeyHex();
const C = mintSiteKeyHex();

function keyed(hex: string) {
  const keyring = new FixedSiteKeyKeyring({ hex });
  return { keyring, sealer: new AesGcmSecretSealer({ keyring }) };
}

function siteDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), "tovu-site-key-recovery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A site whose content.db holds one media provider key sealed under `hex`. */
async function siteWithSealedKey(t: TestContext, hex: string): Promise<string> {
  const dir = siteDir(t);
  const dbPath = path.join(dir, CONTENT_DB_FILENAME);
  openContentDb({ filePath: dbPath }).$client.close();
  const kernel = openSqliteFileKernel<ContentDatabase>({ filePath: dbPath }) as unknown as ContentKernel;
  try {
    await seedPrincipals(kernel, WS, ["principal-1"]);
    const { keyring, sealer } = keyed(hex);
    const record: VaultRecord = { workspaceId: WS, id: "media-fal", kind: "media-provider", ownerKey: "tovu",
      principalId: null, binding: null, provider: "fal", label: "fal", revision: 1, isDefault: true,
      meta: { baseUrl: null, model: null }, sealed: null, last4: null, tokenLength: null,
      createdAt: "2026-10-04T00:00:00.000Z", updatedAt: "2026-10-04T00:00:00.000Z" };
    record.sealed = await sealer.seal({ plaintext: JSON.stringify({ apiKey: "sk-media" }), key: await keyring.activeKey(), aad: buildVaultAad(record) });
    await vaultRepo(kernel).put({ record, expectedRevision: null });
  } finally {
    await (kernel as unknown as { close(): Promise<void> }).close();
  }
  return dir;
}

const writeStorageSecret = (dir: string, hex: string) => writeSealedConnectionString({ siteDir: dir, connectionString: "postgres://site" }, keyed(hex));

for (const normalization of ["invalid-meta", ["conflict"]]) {
  test(`plugin-state recovery validates annotations before rotation: ${JSON.stringify(normalization)}`, async t => {
    const dir = await siteWithSealedKey(t, A);
    const kernel = openSqliteFileKernel<ContentDatabase>({ filePath: path.join(dir, CONTENT_DB_FILENAME) });
    t.after(() => kernel.close());
    const repo = vaultRepo(kernel);
    const media = (await repo.find({ workspaceId: WS, id: "media-fal" }))!;
    const record: VaultRecord = { ...media, id: "plugin-state:acme-office:products", kind: "api-connection", provider: null,
      label: "Plugin settings", isDefault: false, meta: { credentialFormat: "agent-plugin-state", normalization } };
    const source = keyed(A);
    record.sealed = await source.sealer.seal({ plaintext: JSON.stringify({ value: ["files"] }), key: await source.keyring.activeKey(), aad: buildVaultAad(record) });
    await repo.put({ record, expectedRevision: null });
    // why: the rollback is compared against the row as stored, not against the pre-put input. The
    // vault repo used to make the first row of its kind/owner group the default on put; since Jini
    // 2598c2d29 an explicit isDefault:false (as here) is honoured and only an omitted flag auto-defaults.
    const stored = await repo.find(record);
    assert.deepEqual(stored, record);
    const recover = () => siteKeyRecovery.resealFrom({ siteDir: dir, contentKernel: kernel, hex: B, previousHex: A });
    if (typeof normalization !== "string") {
      await assert.rejects(recover(), { code: "invalid-meta" });
      assert.deepEqual(await repo.find(record), stored);
      assert.deepEqual(await repo.find(media), media, "failed recovery rolls back other rotations too");
      return;
    }
    assert.deepEqual(await recover(), { resealed: 2, unreadable: 0 });
    const recovered = (await repo.find(record))!;
    assert.deepEqual(recovered.meta, { credentialFormat: "agent-plugin-state" });
    assert.deepEqual(JSON.parse(await keyed(B).sealer.open({ sealed: recovered.sealed! }, { aad: buildVaultAad(recovered) })), { value: ["files"] });
    await assert.rejects(source.sealer.open({ sealed: recovered.sealed! }, { aad: buildVaultAad(recovered) }));
  });
}

test("a site with no database and no storage secret has nothing to check, discard or reseal", async t => {
  const dir = siteDir(t);
  assert.deepEqual(await siteKeyRecovery.checkKey({ siteDir: dir, hex: A }), { sealed: 0, opens: 0, storageSecret: "absent", metadataOnly: 0, legacy: 0 });
  assert.deepEqual(await siteKeyRecovery.discardNotOpening({ siteDir: dir, hex: A }), { discarded: 0, kept: 0 });
  assert.deepEqual(await siteKeyRecovery.resealFrom({ siteDir: dir, hex: B, previousHex: A }), { resealed: 0, unreadable: 0 });
});

test("checkKey opens the site's own content.db and counts what opens under the candidate key", async t => {
  const dir = await siteWithSealedKey(t, A);
  await writeStorageSecret(dir, A);
  assert.deepEqual(await siteKeyRecovery.checkKey({ siteDir: dir, hex: A }), { sealed: 1, opens: 1, storageSecret: "opens", metadataOnly: 0, legacy: 0 });
  assert.deepEqual(await siteKeyRecovery.checkKey({ siteDir: dir, hex: B }), { sealed: 1, opens: 0, storageSecret: "locked", metadataOnly: 0, legacy: 0 });
});

test("the running site's own kernel is used when there is one, instead of the file", async t => {
  const fileSite = await siteWithSealedKey(t, A);
  const kernel = openSqliteFileKernel<ContentDatabase>({ filePath: path.join(fileSite, CONTENT_DB_FILENAME) }) as unknown as ContentKernel;
  t.after(() => (kernel as unknown as { close(): Promise<void> }).close());
  const empty = siteDir(t);
  assert.deepEqual(await siteKeyRecovery.checkKey({ siteDir: empty, contentKernel: kernel, hex: A }), { sealed: 1, opens: 1, storageSecret: "absent", metadataOnly: 0, legacy: 0 });
});

test("discardNotOpening removes the value that does not open under the kept key", async t => {
  const dir = await siteWithSealedKey(t, A);
  assert.deepEqual(await siteKeyRecovery.discardNotOpening({ siteDir: dir, hex: B }), { discarded: 1, kept: 0 });
  assert.deepEqual(await siteKeyRecovery.checkKey({ siteDir: dir, hex: A }), { sealed: 0, opens: 0, storageSecret: "absent", metadataOnly: 1, legacy: 0 });
});

test("resealFrom moves the sealed row and the storage secret from the previous key onto the new one", async t => {
  const dir = await siteWithSealedKey(t, A);
  await writeStorageSecret(dir, A);
  assert.deepEqual(await siteKeyRecovery.resealFrom({ siteDir: dir, hex: B, previousHex: A }), { resealed: 2, unreadable: 0 });
  assert.deepEqual(await siteKeyRecovery.checkKey({ siteDir: dir, hex: B }), { sealed: 1, opens: 1, storageSecret: "opens", metadataOnly: 0, legacy: 0 });
  assert.equal(await readSealedConnectionString({ siteDir: dir }, { sealer: keyed(B).sealer }), "postgres://site");
});

test("the sealer binding recovery hands to the vault service opens what it seals and refuses another binding", async () => {
  // resealRecord gives SecretsVaultService exactly this pair: the new key's sealer and keyring.
  for (const hex of [A, B]) assert.deepEqual(await secretSealerContractViolations(keyed(hex)), []);
});

test("a row that opens under neither key is counted unreadable and is not rewritten", async t => {
  const dir = await siteWithSealedKey(t, C);
  assert.deepEqual(await siteKeyRecovery.resealFrom({ siteDir: dir, hex: B, previousHex: A }), { resealed: 0, unreadable: 1 });
  assert.deepEqual(await siteKeyRecovery.checkKey({ siteDir: dir, hex: C }), { sealed: 1, opens: 1, storageSecret: "absent", metadataOnly: 0, legacy: 0 });
});

test("a storage secret already under the new key is left alone", async t => {
  const dir = siteDir(t);
  await writeStorageSecret(dir, B);
  assert.deepEqual(await siteKeyRecovery.resealFrom({ siteDir: dir, hex: B, previousHex: A }), { resealed: 0, unreadable: 0 });
});

test("a storage secret that opens under neither key is counted unreadable and left in place", async t => {
  const dir = siteDir(t);
  await writeStorageSecret(dir, C);
  assert.deepEqual(await siteKeyRecovery.resealFrom({ siteDir: dir, hex: B, previousHex: A }), { resealed: 0, unreadable: 1 });
  assert.equal(await readSealedConnectionString({ siteDir: dir }, { sealer: keyed(C).sealer }), "postgres://site");
});

test("the recovery services hand the route the real key writer and minter", () => {
  assert.equal(siteKeyRecovery.installSiteKey, installSiteKey);
  assert.equal(siteKeyRecovery.mintSiteKeyHex, mintSiteKeyHex);
});


for (const target of [A, B]) {
  test(`legacy recovery normalizes through the boot codec, including the same-key case (${target === A ? "same" : "different"})`, async t => {
    const dir = await siteWithSealedKey(t, A);
    const kernel = openSqliteFileKernel<ContentDatabase>({ filePath: path.join(dir, CONTENT_DB_FILENAME) });
    t.after(() => kernel.close());
    const repo = vaultRepo(kernel);
    const record = (await repo.find({ workspaceId: WS, id: "media-fal" }))!;
    const legacy = { table: "media_provider_credentials", workspaceId: WS, id: "fal", principalId: null, provider: "fal", serverId: null, aadVersion: 1 };
    const keyedSource = keyed(A);
    const sealed = await keyedSource.sealer.seal({ plaintext: "legacy-media-key", key: await keyedSource.keyring.activeKey(),
      aad: buildMediaProviderCredentialAad({ workspaceId: WS, providerId: "fal" }) });
    await repo.put({ expectedRevision: record.revision, record: { ...record, sealed, revision: record.revision + 1,
      meta: { ...record.meta, legacyAad: legacy, migration: { ...legacy, mappedId: record.id } } } });
    assert.equal((await siteKeyRecovery.checkKey({ siteDir: dir, contentKernel: kernel, hex: A })).legacy, 1);
    assert.deepEqual(await siteKeyRecovery.resealFrom({ siteDir: dir, contentKernel: kernel, hex: target, previousHex: A }), { resealed: 1, unreadable: 0 });
    const recovered = (await repo.find(record))!;
    assert.equal(recovered.meta.legacyAad, undefined);
    assert.equal(recovered.meta.normalization, undefined);
    assert.deepEqual(JSON.parse(await keyed(target).sealer.open({ sealed: recovered.sealed! }, { aad: buildVaultAad(recovered) })), { apiKey: "legacy-media-key" });
    assert.equal((await siteKeyRecovery.checkKey({ siteDir: dir, contentKernel: kernel, hex: target })).legacy, 0);
  });
}

const owner = (principalId: string) => ({ workspaceId: WS, principalId });
// The owner package's own writer, so the stored form and binding are never restated here.
const signInSecrets = (hex: string) => createSealedMfaSecrets(keyed(hex));

async function storedSignInSecrets(kernel: ContentKernel, table: "owner_mfa_factors" | "owner_mfa_pending") {
  const rows = await kernel.query<{ principal_id: string; sealed_secret: string }>(sql`SELECT principal_id, sealed_secret FROM ${sql.id(table)}`);
  return new Map(rows.map(row => [row.principal_id, row.sealed_secret]));
}

test("resealFrom moves the owner sign-in secrets with the other sealed values", async t => {
  const dir = await siteWithSealedKey(t, A);
  const kernel = openSqliteFileKernel<ContentDatabase>({ filePath: path.join(dir, CONTENT_DB_FILENAME) });
  t.after(() => kernel.close());
  // principal-1 is under the previous key, principal-2 already under the new one, principal-3 under neither.
  for (const [principalId, hex] of [["principal-1", A], ["principal-2", B], ["principal-3", C]] as const) {
    const sealed = await signInSecrets(hex).seal({ ...owner(principalId), secret: `made-up-${principalId}` });
    await kernel.execute(sql`INSERT INTO owner_mfa_factors (workspace_id, principal_id, sealed_secret, last_step) VALUES (${WS}, ${principalId}, ${sealed}, 0)`);
  }
  const pending = await signInSecrets(A).seal({ ...owner("principal-1"), secret: "made-up-pending" });
  await kernel.execute(sql`INSERT INTO owner_mfa_pending (workspace_id, principal_id, purpose, token_hash, expires_at, attempts, sealed_secret)
    VALUES (${WS}, ${"principal-1"}, ${"enroll"}, ${"made-up-hash"}, 0, 0, ${pending})`);
  const before = await storedSignInSecrets(kernel, "owner_mfa_factors");

  assert.deepEqual(await siteKeyRecovery.resealFrom({ siteDir: dir, contentKernel: kernel, hex: B, previousHex: A }), { resealed: 3, unreadable: 1 });

  const factors = await storedSignInSecrets(kernel, "owner_mfa_factors");
  assert.equal(await signInSecrets(B).open({ ...owner("principal-1"), sealedSecret: factors.get("principal-1")! }), "made-up-principal-1");
  assert.equal(factors.get("principal-2"), before.get("principal-2"));
  assert.equal(factors.get("principal-3"), before.get("principal-3"));
  const moved = (await storedSignInSecrets(kernel, "owner_mfa_pending")).get("principal-1")!;
  assert.equal(await signInSecrets(B).open({ ...owner("principal-1"), sealedSecret: moved }), "made-up-pending");
});

/** A pending-token file written by its real writer, sealed under `hex`. */
async function writePendingTokens(dir: string, hex: string): Promise<void> {
  await sealPendingAgentPluginTokensForNewSite({ siteDir: dir, siteKeyId: "made-up-key-id", tokens: { "acme-office": "made-up-token" } },
    { ensure: async () => ({ action: "noop" }) as never, sealerFor: () => keyed(hex) });
}

async function importedTokens(dir: string, hex: string): Promise<string[]> {
  const tokens: string[] = [];
  await applyPendingAgentPluginTokens({ siteDir: dir, sealer: keyed(hex).sealer,
    importToken: async ({ token }) => { tokens.push(token); return "saved"; }, log: { info: () => {}, warn: () => {} } });
  return tokens;
}

test("resealFrom moves the access tokens waiting for the site's first start", async t => {
  const dir = siteDir(t);
  await writePendingTokens(dir, A);
  assert.deepEqual(await siteKeyRecovery.resealFrom({ siteDir: dir, hex: B, previousHex: A }), { resealed: 1, unreadable: 0 });
  assert.deepEqual(await importedTokens(dir, B), ["made-up-token"]);
});

test("a file that cannot be rewritten keeps the database result and is named; a second run finishes it", { skip: process.getuid?.() === 0 }, async t => {
  const database = await siteWithSealedKey(t, A);
  const kernel = openSqliteFileKernel<ContentDatabase>({ filePath: path.join(database, CONTENT_DB_FILENAME) });
  t.after(() => kernel.close());
  const dir = siteDir(t);
  await writePendingTokens(dir, A);
  const run = () => siteKeyRecovery.resealFrom({ siteDir: dir, contentKernel: kernel, hex: B, previousHex: A });
  chmodSync(dir, 0o500);
  let first: Awaited<ReturnType<typeof run>>;
  try {
    first = await run();
  } finally {
    chmodSync(dir, 0o700);
  }
  assert.equal(first.resealed, 1);
  assert.equal(first.unfinished?.length, 1);
  assert.match(first.unfinished![0]!, /^\.pending-agent-plugin-tokens\.json \(/);
  assert.deepEqual(await run(), { resealed: 1, unreadable: 0 });
  assert.deepEqual(await importedTokens(dir, B), ["made-up-token"]);
});

for (const [shape, text] of [["null", "null"], ["an array", "[]"], ["tokens as text", '{"version":1,"tokens":"abc"}'], ["an entry that is no envelope", '{"version":1,"tokens":{"acme-office":null}}']] as const) {
  test(`resealFrom counts a waiting-token file holding ${shape} as unreadable and leaves it`, async t => {
    const dir = siteDir(t);
    const file = path.join(dir, ".pending-agent-plugin-tokens.json");
    writeFileSync(file, text);
    assert.deepEqual(await siteKeyRecovery.resealFrom({ siteDir: dir, hex: B, previousHex: A }), { resealed: 0, unreadable: 1 });
    assert.equal(readFileSync(file, "utf8"), text);
  });
}

test("checkKey counts sign-in secrets and waiting tokens apart from the values Start fresh removes", async t => {
  const dir = await siteWithSealedKey(t, A);
  const kernel = openSqliteFileKernel<ContentDatabase>({ filePath: path.join(dir, CONTENT_DB_FILENAME) });
  t.after(() => kernel.close());
  for (const principalId of ["principal-1", "principal-2"]) {
    const sealed = await signInSecrets(A).seal({ ...owner(principalId), secret: `made-up-${principalId}` });
    await kernel.execute(sql`INSERT INTO owner_mfa_factors (workspace_id, principal_id, sealed_secret, last_step) VALUES (${WS}, ${principalId}, ${sealed}, 0)`);
  }
  await writePendingTokens(dir, A);
  const rest = { sealed: 1, storageSecret: "absent", metadataOnly: 0, legacy: 0 } as const;
  assert.deepEqual(await siteKeyRecovery.checkKey({ siteDir: dir, contentKernel: kernel, hex: A }),
    { ...rest, opens: 1, signIn: { opens: 2, lockedPeople: 0 }, waitingTokens: { opens: 1 } });
  assert.deepEqual(await siteKeyRecovery.checkKey({ siteDir: dir, contentKernel: kernel, hex: B }),
    { ...rest, opens: 0, signIn: { opens: 0, lockedPeople: 2 }, waitingTokens: { opens: 0 } });
});
