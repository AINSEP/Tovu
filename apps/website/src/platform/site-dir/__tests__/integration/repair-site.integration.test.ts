import "../helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import Database from "better-sqlite3";

import { openContentDb } from "../../../db/sqlite/content-db.js";
import { InternalError, ValidationError } from "../../errors.js";
import { readSiteDir } from "../../read-site-dir.js";
import { classifySiteMarkers, planRepairSite, repairSite, SiteRepairRefusedError } from "../../repair-site.js";
import { runtimeSchemaVersion } from "../../schema-guard.js";
import { listSites } from "../../site-registry.js";

/**
 * @file `repairSite`/`planRepairSite` — TDD certification, integration tier.
 *
 * Every fixture here is a throwaway directory built under `os.tmpdir()` via `fs.mkdtempSync` —
 * never `apps/website/sites/tovu-com/`, the real site this feature exists to repair (mirrors
 * `init-site.integration.test.ts`'s and `duplicate-site.integration.test.ts`'s own fixture
 * discipline). Each assertion is written to fail under the specific regression it targets: "no
 * error thrown" alone would pass a refusal that silently wrote a wrong stamp, so every refusal case
 * also asserts the target directory was left byte-for-byte untouched, not just that SOME error was
 * thrown.
 */

function mkTempDir(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tovu-repair-site-")));
}

/** A real, fully-migrated content.db — the happy-path fixture. `openContentDb` on a fresh tmp path
 *  creates + migrates + closes cleanly, exactly like a real site's db that was never given markers. */
function writeMigratedDb(dir: string): void {
  const db = openContentDb({ filePath: path.join(dir, "content.db") });
  db.$client.close();
}

/** A bare sqlite file with an unrelated table but no `__drizzle_migrations` at all — a db that has
 *  literally never been opened through `openContentDb`/Drizzle's migrator. */
function writeUnmigratedDb(dir: string): void {
  const sqlite = new Database(path.join(dir, "content.db"));
  sqlite.exec("CREATE TABLE unrelated (id INTEGER PRIMARY KEY)");
  sqlite.close();
}

/** A migrated db with one extra `__drizzle_migrations` row whose `created_at` matches no journal
 *  entry this runtime bundles — the exact divergent-lineage shape
 *  `content-db-schema-guard.unit.test.ts` already certifies for the sibling boot guard. */
function writeDivergedDb(dir: string): void {
  const dbPath = path.join(dir, "content.db");
  const db = openContentDb({ filePath: dbPath });
  db.$client.exec(`INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('fabricated-hash', 9999999999999)`);
  db.$client.close();
}

test("repairSite(): happy path — derives the schema stamp from the db's own migration history and writes markers identical in shape to initSite's", async () => {
  const dir = mkTempDir();
  writeMigratedDb(dir);
  const runtime = runtimeSchemaVersion();

  const result = await repairSite({ dir });

  assert.equal(result.dir, dir);
  assert.match(result.siteId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.equal(result.schemaVersion, runtime.index, "the stamped version must be the db's OWN applied migration index, which for a freshly-migrated db equals the runtime's");
  assert.equal(result.schemaTag, runtime.tag);

  // The written files must be independently readable by the SAME validator `serve` trusts — not
  // just "some JSON exists at these paths".
  const { config, meta } = readSiteDir({ dir });
  assert.equal(config.name, path.basename(dir), "config.json.name defaults to the target's basename, same as initSite's own default");
  assert.equal(config.domain, null);
  assert.equal(config.port, null);
  assert.equal(meta.siteId, result.siteId);
  assert.equal(meta.schemaVersion, runtime.index);
  assert.equal(meta.schemaTag, runtime.tag);
  assert.notEqual(meta.templateId, "starter", "a repaired site never went through readTemplate — its templateId must be honestly unknown, not guessed");
});

test("repairSite(): a repaired site is indistinguishable from a freshly-initSite'd one to listSites()", async () => {
  const parent = mkTempDir();
  const sitesRoot = path.join(parent, "sites");
  fs.mkdirSync(sitesRoot);
  const siteDir = path.join(sitesRoot, "my-repaired-site");
  fs.mkdirSync(siteDir);
  writeMigratedDb(siteDir);

  await repairSite({ dir: siteDir, name: "My Repaired Site" });

  const sites = listSites({ cwd: parent, homeDir: parent, env: { TOVU_SITE_ROOTS: sitesRoot } });
  assert.equal(sites.length, 1, "listSites must recognize the repaired directory as a real site");
  assert.equal(sites[0].name, "my-repaired-site");
  assert.equal(sites[0].dir, siteDir);
  assert.equal(sites[0].displayName, "My Repaired Site");
});

test("repairSite(): refuses when a marker file already exists, and never overwrites it", async () => {
  const dir = mkTempDir();
  writeMigratedDb(dir);
  const sentinelConfig = JSON.stringify({ name: "do-not-touch", domain: null, port: null });
  fs.writeFileSync(path.join(dir, "config.json"), sentinelConfig);

  await assert.rejects(
    () => repairSite({ dir }),
    (err: unknown) => {
      assert.ok(err instanceof SiteRepairRefusedError);
      assert.equal(err.reason, "MARKER_ALREADY_EXISTS");
      assert.match(err.message, /already has config\.json/);
      return true;
    }
  );

  assert.equal(fs.readFileSync(path.join(dir, "config.json"), "utf8"), sentinelConfig, "the pre-existing config.json must be byte-for-byte untouched");
  assert.equal(fs.existsSync(path.join(dir, ".site-meta.json")), false, "no .site-meta.json must be written when the repair is refused");
});

test("repairSite(): refuses when content.db is missing, and writes nothing", async () => {
  const dir = mkTempDir();

  await assert.rejects(
    () => repairSite({ dir }),
    (err: unknown) => {
      assert.ok(err instanceof SiteRepairRefusedError);
      assert.equal(err.reason, "CONTENT_DB_MISSING");
      return true;
    }
  );

  assert.deepEqual(fs.readdirSync(dir), [], "an empty target directory must stay empty after a refused repair");
});

test("repairSite(): refuses when content.db has never been migrated, and writes nothing", async () => {
  const dir = mkTempDir();
  writeUnmigratedDb(dir);

  await assert.rejects(
    () => repairSite({ dir }),
    (err: unknown) => {
      assert.ok(err instanceof SiteRepairRefusedError);
      assert.equal(err.reason, "CONTENT_DB_UNMIGRATED");
      return true;
    }
  );

  assert.equal(fs.existsSync(path.join(dir, "config.json")), false);
  assert.equal(fs.existsSync(path.join(dir, ".site-meta.json")), false);
});

test("repairSite(): refuses a divergent schema lineage rather than guessing, and writes nothing — the load-bearing case this whole feature exists to get right", async () => {
  const dir = mkTempDir();
  writeDivergedDb(dir);

  await assert.rejects(
    () => repairSite({ dir }),
    (err: unknown) => {
      assert.ok(err instanceof SiteRepairRefusedError);
      assert.equal(err.reason, "CONTENT_DB_DIVERGED");
      assert.match(err.message, /divergent schema lineage/);
      return true;
    }
  );

  assert.equal(fs.existsSync(path.join(dir, "config.json")), false, "a divergent lineage must never produce a stamped config.json");
  assert.equal(fs.existsSync(path.join(dir, ".site-meta.json")), false, "a divergent lineage must NEVER produce a .site-meta.json stamp — this is the exact failure mode this feature must not have");
});

test("repairSite(): refuses a target that is not an existing directory", async () => {
  const parent = mkTempDir();
  const missing = path.join(parent, "does-not-exist");

  await assert.rejects(
    () => repairSite({ dir: missing }),
    (err: unknown) => {
      assert.ok(err instanceof SiteRepairRefusedError);
      assert.equal(err.reason, "NOT_A_DIRECTORY");
      return true;
    }
  );
});

test("repairSite(): an invalid --name is a ValidationError, checked before anything is written", async () => {
  const dir = mkTempDir();
  writeMigratedDb(dir);

  await assert.rejects(() => repairSite({ dir, name: "   " }), ValidationError);
  assert.equal(fs.existsSync(path.join(dir, "config.json")), false, "an invalid name must not leave a partial write behind");
});

test("planRepairSite(): previews the exact plan repairSite() would write, without writing anything", async () => {
  const dir = mkTempDir();
  writeMigratedDb(dir);
  const runtime = runtimeSchemaVersion();

  const plan = await planRepairSite({ dir, name: "Preview Me" });

  assert.equal(plan.dir, dir);
  assert.equal(plan.config.name, "Preview Me");
  assert.equal(plan.meta.schemaVersion, runtime.index);
  assert.equal(plan.meta.schemaTag, runtime.tag);
  assert.equal(fs.existsSync(path.join(dir, "config.json")), false, "planRepairSite must never write — it is a preview only");
  assert.equal(fs.existsSync(path.join(dir, ".site-meta.json")), false);
});

test("repairSite stamps an older recognized migration identity without migrating the database", async (t) => {
  const dir = mkTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeMigratedDb(dir);
  const journal = JSON.parse(fs.readFileSync(new URL("../../../db/drizzle/meta/_journal.json", import.meta.url), "utf8")) as {
    entries: Array<{ idx: number; tag: string; when: number }>;
  };
  const historical = journal.entries.at(-2)!;
  assert.ok(historical.idx < runtimeSchemaVersion().index);
  const dbPath = path.join(dir, "content.db");
  const db = new Database(dbPath);
  try {
    db.prepare("DELETE FROM __drizzle_migrations WHERE created_at > ?").run(historical.when);
    assert.equal((db.prepare("SELECT MAX(created_at) AS stamp FROM __drizzle_migrations").get() as { stamp: number }).stamp, historical.when);
  } finally {
    db.close();
  }
  const before = fs.readFileSync(dbPath);
  const result = await repairSite({ dir });
  assert.equal(result.schemaVersion, historical.idx);
  assert.equal(result.schemaTag, historical.tag);
  const { meta } = readSiteDir({ dir });
  assert.equal(meta.schemaVersion, historical.idx);
  assert.equal(meta.schemaTag, historical.tag);
  assert.deepEqual(fs.readFileSync(dbPath), before, "repair must never upgrade the existing database");
});

test("repairSite metadata write failure removes only its new config and preserves existing site data", async (t) => {
  const dir = mkTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeMigratedDb(dir);
  const dbPath = path.join(dir, "content.db");
  const before = fs.readFileSync(dbPath);
  const uploadPath = path.join(dir, "uploads", "existing.bin");
  fs.mkdirSync(path.dirname(uploadPath));
  fs.writeFileSync(uploadPath, Buffer.from([0, 255, 72, 19]));
  const rename = fs.renameSync;
  let failedMetaWrite = false;
  const fault = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === path.join(dir, ".site-meta.json")) {
      assert.ok(fs.existsSync(path.join(dir, "config.json")), "fault occurs after config succeeds");
      failedMetaWrite = true;
      throw new Error("injected metadata rename failure");
    }
    return rename(from, to);
  });
  try {
    await assert.rejects(repairSite({ dir }), (error: unknown) => {
      assert.ok(error instanceof InternalError);
      assert.match(error.message, /injected metadata rename failure/);
      return true;
    });
  } finally {
    fault.mock.restore();
  }
  assert.equal(failedMetaWrite, true);
  assert.equal(fs.existsSync(path.join(dir, "config.json")), false);
  assert.equal(fs.existsSync(path.join(dir, ".site-meta.json")), false);
  assert.deepEqual(fs.readFileSync(dbPath), before);
  assert.deepEqual(fs.readFileSync(uploadPath), Buffer.from([0, 255, 72, 19]));
});

test("repairSite still surfaces the metadata-write error when removing the uncommitted config fails", async t => {
  const dir = mkTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeMigratedDb(dir);
  const configPath = path.join(dir, "config.json");
  const metaPath = path.join(dir, ".site-meta.json");
  const dbPath = path.join(dir, "content.db");
  const databaseBefore = fs.readFileSync(dbPath);
  const rename = fs.renameSync;
  const unlink = fs.unlinkSync;
  const attemptedRollback: string[] = [];
  const renameFault = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (to === metaPath) throw new Error("metadata commit refused");
    return rename(from, to);
  });
  const unlinkFault = t.mock.method(fs, "unlinkSync", (target: fs.PathLike) => {
    if (target !== configPath) return unlink(target);
    attemptedRollback.push(target);
    throw new Error("config rollback refused");
  });
  try {
    await assert.rejects(repairSite({ dir, name: "Recovered notes" }), {
      constructor: InternalError, name: "InternalError",
      message: `repairSite: failed while writing markers at ${dir}: metadata commit refused`,
    });
  } finally {
    unlinkFault.mock.restore();
    renameFault.mock.restore();
  }
  assert.deepEqual(attemptedRollback, [configPath]);
  assert.deepEqual(JSON.parse(fs.readFileSync(configPath, "utf8")), { name: "Recovered notes", domain: null, port: null });
  assert.equal(fs.existsSync(metaPath), false);
  assert.throws(() => readSiteDir({ dir }), { name: "SiteDirInvalidError", message: /\.site-meta\.json/ });
  assert.deepEqual(fs.readFileSync(dbPath), databaseBefore);
});

test("repairSite refuses a file target without altering its bytes or writing adjacent markers", async (t) => {
  const parent = mkTempDir();
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const dir = path.join(parent, "site-file");
  fs.writeFileSync(dir, "irreplaceable file contents");
  await assert.rejects(repairSite({ dir }), {
    constructor: SiteRepairRefusedError,
    name: "SiteRepairRefusedError",
    reason: "NOT_A_DIRECTORY",
    message: `repairSite: refusing — ${dir} is not an existing directory; repairSite writes markers into an ALREADY-populated site directory (use 'tovu init' to create a brand-new one)`,
  });
  assert.equal(fs.readFileSync(dir, "utf8"), "irreplaceable file contents");
  assert.deepEqual(fs.readdirSync(parent), ["site-file"]);
});

test("a full meta without config is partial and repair preserves the existing meta", async (t) => {
  const dir = mkTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const metaPath = path.join(dir, ".site-meta.json");
  const meta = JSON.stringify({ siteId: "existing-site", templateId: "starter", templateVersion: "1", schemaVersion: 0, schemaTag: "existing-schema", createdAt: "2026-01-02T03:04:05.000Z" });
  fs.writeFileSync(metaPath, meta);
  assert.deepEqual(classifySiteMarkers({ target: dir }), {
    state: "partial", present: [".site-meta.json"], missing: ["config.json"], keyOnlyMeta: false,
  });
  await assert.rejects(planRepairSite({ dir }), {
    constructor: SiteRepairRefusedError,
    reason: "MARKER_ALREADY_EXISTS",
    message: `repairSite: refusing — ${dir} already has .site-meta.json — a repair must never overwrite an existing marker file`,
  });
  assert.equal(fs.readFileSync(metaPath, "utf8"), meta);
  assert.deepEqual(fs.readdirSync(dir), [".site-meta.json"]);
});

test("a failed first marker write leaves the database intact and a later repair can succeed", async (t) => {
  const dir = mkTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeMigratedDb(dir);
  const dbPath = path.join(dir, "content.db");
  const before = fs.readFileSync(dbPath);
  const configPath = path.join(dir, "config.json");
  const rename = fs.renameSync;
  const failedTargets: string[] = [];
  const fault = t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) !== configPath) return rename(from, to);
    failedTargets.push(String(to));
    throw new Error("config commit refused");
  });
  try {
    await assert.rejects(repairSite({ dir, name: "Recovered site" }), {
      constructor: InternalError,
      message: `repairSite: failed while writing markers at ${dir}: config commit refused`,
    });
  } finally {
    fault.mock.restore();
  }
  assert.deepEqual(failedTargets, [configPath]);
  assert.equal(fs.existsSync(configPath), false);
  assert.equal(fs.existsSync(path.join(dir, ".site-meta.json")), false);
  assert.deepEqual(fs.readFileSync(dbPath), before);
  const result = await repairSite({ dir, name: "Recovered site" });
  const { config, meta } = readSiteDir({ dir });
  assert.deepEqual(config, { name: "Recovered site", domain: null, port: null });
  assert.equal(meta.siteId, result.siteId);
  assert.deepEqual(fs.readFileSync(dbPath), before);
});
