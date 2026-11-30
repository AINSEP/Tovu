import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock, type TestContext } from "node:test";
import { contentKernel } from "#src/platform/db/content-kernel";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { composeIdentitySettings } from "../identity-settings.js";

/**
 * @file `composeIdentitySettings` over a real in-memory content database: the settings principal
 * lookup's `list`/`save` reach the identity principal repo; the site display name and creation time
 * zone come from the bound site folder (never for `:memory:`); and the opt-in boot password reset
 * does nothing when the caller supplied its own database, and logs its failure when owner
 * recovery storage refuses a write after identity is ready, without exposing the reset password.
 */

type Required = Parameters<typeof composeIdentitySettings>[0];
const NOW = Date.parse("2031-02-03T04:05:06.000Z");

function siteFolder(t: TestContext, config: Record<string, unknown> | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "tovu-identity-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (config) writeFileSync(join(dir, "config.json"), JSON.stringify(config));
  return dir;
}

function compose(t: TestContext, { dbPath = ":memory:", overrides = {}, beforeReset }: {
  dbPath?: string; overrides?: Required["overrides"]; beforeReset?: () => Promise<void>;
} = {}) {
  const db = openContentDb({ filePath: ":memory:" });
  db.$client.prepare("INSERT INTO workspaces (id, name, slug, created_at) VALUES (?, ?, ?, ?)").run("site-7", "site-7", "site-7", "2031-01-01T00:00:00.000Z");
  const kernel = contentKernel({ store: db });
  const restorePoints: unknown[] = [];
  let ids = 0;
  const deps = composeIdentitySettings({
    kernel, workspaceId: "site-7", clock: { nowMs: () => NOW, nowIso: () => new Date(NOW).toISOString() },
    idGen: { newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}` },
    storeBound: { dbOps: { captureRestorePoint: async (input: unknown) => { restorePoints.push(input); await beforeReset?.(); } } },
    overrides, dbPath,
  } as unknown as Required);
  t.after(async () => { await deps.siteTitleReady.catch(() => undefined); await deps.adminPasswordResetReady; await kernel.close(); });
  return { db, deps, restorePoints };
}

function withResetPassword(t: TestContext) {
  const before = process.env.TOVU_ADMIN_RESET_PASSWORD;
  const beforeSeed = process.env.TOVU_ADMIN_PASSWORD;
  process.env.TOVU_ADMIN_RESET_PASSWORD = "pw-reset-7-for-recovery";
  process.env.TOVU_ADMIN_PASSWORD = "pw-before-reset-7";
  t.after(() => {
    if (before === undefined) delete process.env.TOVU_ADMIN_RESET_PASSWORD; else process.env.TOVU_ADMIN_RESET_PASSWORD = before;
    if (beforeSeed === undefined) delete process.env.TOVU_ADMIN_PASSWORD; else process.env.TOVU_ADMIN_PASSWORD = beforeSeed;
  });
}

function captureErrors(t: TestContext) {
  const errors: string[] = [];
  const spy = mock.method(console, "error", (...args: unknown[]) => { errors.push(args.map(String).join(" ")); });
  t.after(() => spy.mock.restore());
  return errors;
}

test("the settings principal lookup's list and save reach the identity principal repo", async t => {
  const { deps } = compose(t);
  await deps.identity.identityReady;
  const listed = await deps.settingsPrincipals.list({ workspaceId: "site-7" });
  assert.deepEqual(listed.map(row => row.id).sort(), (await deps.identity.principalRepo.list({ workspaceId: "site-7" })).map(row => row.id).sort());
  const ownerId = await deps.identity.ownerPrincipalId;
  const owner = listed.find(row => row.id === ownerId);
  assert.ok(owner, "the seeded owner principal is listed");
  await deps.settingsPrincipals.save({ ...owner, displayName: "Renamed Owner" });
  const reread = (await deps.identity.principalRepo.list({ workspaceId: "site-7" })).find(row => row.id === owner.id);
  assert.equal(reread?.displayName, "Renamed Owner");
});

test("a :memory: database has no site display name or creation zone, even with a bound site folder", async t => {
  const dir = siteFolder(t, { name: "Bakery", timezone: "Pacific/Auckland" });
  const { deps } = compose(t, { overrides: { siteBinding: { dir, name: "bakery" } } as Required["overrides"] });
  await deps.siteSettingsReady;
  assert.equal(deps.siteDisplayName.read(), undefined);
  assert.equal(await deps.siteTimeZone.resolveTimeZone({ workspaceId: "site-7" }), Intl.DateTimeFormat().resolvedOptions().timeZone);
});

test("a bound site folder, not the database's folder, supplies the display name and creation zone", async t => {
  const dir = siteFolder(t, { name: "Bakery", timezone: "Pacific/Auckland" });
  const dbDir = siteFolder(t, undefined);
  mkdirSync(join(dbDir, "data"));
  const { deps } = compose(t, { dbPath: join(dbDir, "data", "content.db"), overrides: { siteBinding: { dir, name: "bakery" } } as Required["overrides"] });
  await deps.siteSettingsReady;
  assert.equal(deps.siteDisplayName.read(), "Bakery");
  assert.equal(await deps.siteTimeZone.resolveTimeZone({ workspaceId: "site-7" }), "Pacific/Auckland");
});

for (const supplied of ["db", "store"] as const) {
  test(`the boot password reset does nothing when the caller supplied its own ${supplied}`, async t => {
    withResetPassword(t);
    const errors = captureErrors(t);
    const { deps, restorePoints } = compose(t, { overrides: { [supplied]: {} } as Required["overrides"] });
    assert.equal(await deps.adminPasswordResetReady, undefined);
    await deps.identity.identityReady;
    assert.deepEqual(restorePoints, []);
    assert.deepEqual(errors.filter(line => line.includes("[admin-password-reset]")), []);
  });
}

// The host's own "recovery storage is unavailable" pre-check was deleted as an impossible branch
// (f44f127521: the composed identity always carries `recoveryCodes`), so the realistic storage
// failure is the store refusing its write inside the reset transaction, after the backup.
test("the boot password reset logs its failure when owner recovery storage fails once identity is ready", async t => {
  withResetPassword(t);
  const errors = captureErrors(t);
  const { deps, restorePoints } = compose(t);
  const codes = deps.identity.recoveryCodes;
  Object.assign(deps.identity, { recoveryCodes: { ...codes, clear: async () => { throw new Error("Owner recovery storage refused the write"); } } });
  await deps.adminPasswordResetReady;
  const logged = errors.filter(line => line.includes("[admin-password-reset]"));
  assert.equal(logged.length, 1);
  assert.match(logged[0] ?? "", /^\[admin-password-reset\] FAILED: the owner password could not be reset\./);
  assert.match(logged[0] ?? "", /Owner recovery storage refused the write/);
  assert.deepEqual(restorePoints, [{ scopeId: "boot-admin-password-reset" }], "the backup is taken before the write that then failed");
});

test("the boot password reset logs a recovery-store failure, redacts the password and rolls back the credential", async t => {
  withResetPassword(t);
  const errors = captureErrors(t);
  let originalHash: string | undefined;
  const { db, deps, restorePoints } = compose(t, { beforeReset: async () => {
    const scope = { workspaceId: "site-7", principalId: await deps.identity.ownerPrincipalId };
    originalHash = (await deps.identity.userRepo.findByPrincipalId(scope))?.passwordHash;
    // The backup port runs after seeding and before any reset write; no timing race with boot.
    await deps.identity.recoveryCodes.replace({ ...scope, hashes: ["recovery-hash-7"] });
    // A real SQLite refusal reaches the bound store without breaking its required-field contract.
    db.$client.exec(`CREATE TRIGGER refuse_recovery_clear BEFORE DELETE ON owner_recovery_codes
      BEGIN SELECT RAISE(ABORT, 'recovery store refused pw-reset-7-for-recovery'); END`);
  } });
  await deps.adminPasswordResetReady;
  const principalId = await deps.identity.ownerPrincipalId;
  const scope = { workspaceId: "site-7", principalId };
  const logged = errors.filter(line => line.includes("[admin-password-reset]"));
  assert.equal(logged.length, 1);
  assert.match(logged[0] ?? "", /^\[admin-password-reset\] FAILED: the owner password could not be reset\./);
  assert.match(logged[0] ?? "", /recovery store refused/);
  assert.ok(!errors.join("\n").includes("pw-reset-7"), "even a prefix of the configured password never reaches logs");
  assert.deepEqual(restorePoints, [{ scopeId: "boot-admin-password-reset" }]);
  const owner = await deps.identity.userRepo.findByPrincipalId(scope);
  assert.ok(owner);
  assert.equal(typeof originalHash, "string");
  assert.equal(owner.passwordHash, originalHash, "the failed clear rolls back the password write");
  assert.equal(await deps.identity.passwordHasher.verify({ hash: owner.passwordHash, password: "pw-reset-7-for-recovery" }), false);
  assert.equal(await deps.identity.recoveryCodes.contains({ ...scope, hash: "recovery-hash-7" }), true);
});
