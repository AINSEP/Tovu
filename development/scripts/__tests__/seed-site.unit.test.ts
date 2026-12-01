import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";

import { openContentDb } from "../../../apps/website/src/platform/db/sqlite/content-db.js";
import { findMissingSeedBlobs, resolveSeedSitePaths, seedSite } from "../seed-site.mjs";
import { createSitesWorkspace } from "../../../apps/website/src/platform/site-dir/sites-home.js";
import { vaultFixture, vaultStep } from "../../../apps/website/src/platform/db/migrations/__tests__/secrets-vault.fixture.js";
import { sqliteConnectionOf } from "../../../apps/website/src/platform/db/kernel/drivers/sqlite.js";
import { sql } from "kysely";

/** Minimal pre-migration SQLite site: the reset explicitly supports absent settings tables. */
function minimalSeedFixture({ t }: { t: TestContext }, { transientTables = [] }: { transientTables?: string[] } = {}) {
  const liveDir = mkdtempSync(join(tmpdir(), "seed-failure-paths-"));
  t.after(() => rmSync(liveDir, { recursive: true, force: true }));
  const paths = { siteName: "failure-fixture", liveDir,
    liveDbPath: join(liveDir, "content.db"), seedDbPath: join(liveDir, "content.seed.db") };
  const db = new Database(paths.liveDbPath);
  try {
    db.exec("CREATE TABLE identity_users (last_login_at TEXT); CREATE TABLE asset_blobs (storage_key TEXT, sha256 TEXT)");
    for (const table of transientTables) db.exec(`CREATE TABLE "${table}" (value TEXT); INSERT INTO "${table}" VALUES ('private sentinel')`);
  } finally { db.close(); }
  return paths;
}

test("seedSite: a missing live database refuses publication and preserves the old seed", async t => {
  const paths = minimalSeedFixture({ t });
  rmSync(paths.liveDbPath);
  writeFileSync(paths.seedDbPath, "previous seed");
  await assert.rejects(seedSite(paths), { name: "Error",
    message: `seed-site: no live content.db at ${paths.liveDbPath} — nothing to seed from.` });
  assert.equal(readFileSync(paths.seedDbPath, "utf8"), "previous seed");
  assert.equal(existsSync(paths.liveDbPath), false);
});

test("seedSite: a failed SQLite integrity check preserves both the live bytes and old seed", async t => {
  const paths = minimalSeedFixture({ t }, { transientTables: ["orphan"] });
  const db = new Database(paths.liveDbPath);
  try {
    // Leave an allocated b-tree page without a schema owner: SQLite opens it, but integrity_check rejects it.
    db.exec("PRAGMA writable_schema = ON; DELETE FROM sqlite_master WHERE name = 'orphan'; PRAGMA writable_schema = OFF;");
  } finally { db.close(); }
  const before = readFileSync(paths.liveDbPath);
  writeFileSync(paths.seedDbPath, "previous seed");
  await assert.rejects(seedSite(paths), { name: "Error", message: /^seed-site: scratch copy failed integrity_check:/ });
  assert.deepEqual(readFileSync(paths.liveDbPath), before);
  assert.equal(readFileSync(paths.seedDbPath, "utf8"), "previous seed");
});

for (const change of ["size", "mtime"] as const) {
  test(`seedSite: detects a concurrent live ${change} change after copying`, async t => {
    const paths = minimalSeedFixture({ t });
    const before = readFileSync(paths.liveDbPath);
    const initialStat = statSync(paths.liveDbPath);
    const pending = seedSite(paths);
    // seedSite yields during the title reset after copying; no timer or scheduler race is needed.
    if (change === "size") writeFileSync(paths.liveDbPath, Buffer.concat([before, Buffer.from("concurrent writer")]));
    else utimesSync(paths.liveDbPath, initialStat.atime, new Date(initialStat.mtimeMs + 60_000));
    const changed = statSync(paths.liveDbPath);
    assert.equal(change === "size" ? changed.size > initialStat.size : changed.mtimeMs > initialStat.mtimeMs, true);
    await assert.rejects(pending, { name: "Error", message: /^seed-site: LIVE db at .* changed during this run .*This script must never mutate it/ });
    assert.deepEqual(readFileSync(paths.liveDbPath), change === "size"
      ? Buffer.concat([before, Buffer.from("concurrent writer")]) : before);
    assert.equal(statSync(paths.liveDbPath).mtimeMs, changed.mtimeMs);
  });
}

test("seedSite: a complete legacy transient schema is pruned without a skipped-table notice", async t => {
  const tables = ["ai_chat_messages", "assistant_agent_sessions", "ai_chats", "sessions", "agent_tool_attempts",
    "outbox_events", "change_set_items", "change_sets", "setting_revisions", "entry_revisions", "content_type_revisions",
    "redirect_revisions", "taxonomy_revisions", "member_revisions", "newsletter_campaign_revisions",
    "admin_execution_credentials", "site_assistant_credentials", "publish_credential_sets", "external_mcp_servers",
    "secrets_vault", "database_transfer_destinations", "publish_content_peers", "oauth_pending_authorizations",
    "oauth_device_authorizations", "composio_config", "composio_connector_credentials", "vendor_credential_sets",
    "media_provider_credentials", "custom_credential_sets", "source_control_credential_sets", "api_keys", "form_submissions"];
  const paths = minimalSeedFixture({ t }, { transientTables: tables });
  const before = readFileSync(paths.liveDbPath);
  const log = t.mock.method(console, "log", () => {});
  await seedSite(paths);
  assert.deepEqual(readFileSync(paths.liveDbPath), before);
  const seed = new Database(paths.seedDbPath, { readonly: true, fileMustExist: true });
  try {
    for (const table of tables) assert.deepEqual(seed.prepare(`SELECT * FROM "${table}"`).all(), [], table);
  } finally { seed.close(); }
  const output = log.mock.calls.map(call => call.arguments.join(" ")).join("\n");
  assert.match(output, /pruned:.*sessions=1/);
  assert.doesNotMatch(output, /skipped:/);
});

test("findMissingSeedBlobs: a missing git executable fails closed with its spawn error", t => {
  const paths = minimalSeedFixture({ t });
  const source = `
    import Database from 'better-sqlite3';
    import { findMissingSeedBlobs } from ${JSON.stringify(new URL('../seed-site.mjs', import.meta.url).href)};
    const db = new Database(':memory:');
    db.exec("CREATE TABLE asset_blobs (storage_key TEXT, sha256 TEXT); INSERT INTO asset_blobs VALUES ('ws/missing', 'hash')");
    try { findMissingSeedBlobs(db, ${JSON.stringify(paths.liveDir)}); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
    finally { db.close(); }
  `;
  const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "-e", source], {
    encoding: "utf8", timeout: 10_000, env: { ...process.env, PATH: "" },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /seed-site: cannot ask git.*spawnSync git ENOENT/);
  assert.match(result.stderr, /Run `npm run seed:site` inside a git checkout/);
  assert.equal(existsSync(paths.seedDbPath), false);
});

for (const placement of ["legacy", "data.nosync", "appData"] as const) {
  test(`seed CLI resolves a moved home's ${placement} database instead of the checkout copy`, () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "tovu-seed-cli-paths-")));
    try {
      const cwd = join(root, "repo");
      const options = { cwd, homeDir: root, env: {} };
      const workspace = createSitesWorkspace({}, options);
      const liveDir = join(workspace.home({}), "selected");
      mkdirSync(liveDir, { recursive: true });
      writeFileSync(join(liveDir, "config.json"), '{"name":"Selected"}');
      writeFileSync(join(liveDir, ".site-meta.json"), '{"siteId":"seed-cli-selected"}');
      const liveDbPath = placement === "appData"
        ? join(workspace.config({}).appData, "databases", "seed-cli-selected", "content.db")
        : join(liveDir, ...(placement === "legacy" ? [] : ["data.nosync"]), "content.db");
      if (placement === "appData") workspace.updateConfig({ patch: { databases: "appData" } });
      mkdirSync(join(liveDbPath, ".."), { recursive: true });
      writeFileSync(liveDbPath, "live-fixture");
      const decoyDir = join(cwd, "sites", "selected");
      mkdirSync(decoyDir, { recursive: true });
      writeFileSync(join(decoyDir, "content.db"), "checkout-decoy");
      const expected = { siteName: "selected", liveDir, liveDbPath, seedDbPath: join(liveDir, "content.seed.db") };
      const env = { TOVU_SITE: "other", TOVU_SITE_DIR: decoyDir };
      assert.deepEqual(resolveSeedSitePaths({ argv: ["--site", "selected"] }, { ...options, env }), expected);
      assert.deepEqual(env, { TOVU_SITE: "other", TOVU_SITE_DIR: decoyDir }, "selection must not mutate the caller's env");
      assert.deepEqual(resolveSeedSitePaths({ argv: [] }, { ...options, env: { TOVU_SITE: "selected" } }), expected);
      assert.deepEqual(resolveSeedSitePaths({ argv: [] }, { ...options, env: { TOVU_SITE: "selected", TOVU_SITE_DIR: liveDir } }), expected);
      assert.equal(readFileSync(liveDbPath, "utf8"), "live-fixture");
      assert.equal(readFileSync(join(decoyDir, "content.db"), "utf8"), "checkout-decoy");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test("seed CLI keeps the default and named checkout fallbacks when no home site exists", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tovu-seed-cli-fallback-")));
  try {
    const cwd = join(root, "repo");
    const options = { cwd, homeDir: root, env: {} };
    for (const [argv, siteName] of [[[], "tovu-dev"], [["--site", "named"], "named"]] as const) {
      const liveDir = join(cwd, "sites", siteName);
      const paths = resolveSeedSitePaths({ argv: [...argv] }, options);
      assert.deepEqual(paths, { siteName, liveDir, liveDbPath: join(liveDir, "data.nosync", "content.db"), seedDbPath: join(liveDir, "content.seed.db") });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("seed:site entrypoint publishes from data.nosync and preserves the live database", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tovu-seed-cli-entrypoint-")));
  try {
    const liveDir = join(root, "Documents", "Tovu", "selected");
    const liveDbPath = join(liveDir, "data.nosync", "content.db");
    mkdirSync(join(liveDbPath, ".."), { recursive: true });
    writeFileSync(join(liveDir, "config.json"), '{"name":"Selected"}');
    writeFileSync(join(liveDir, ".site-meta.json"), '{"siteId":"seed-cli-entrypoint"}');
    const db = openContentDb({ filePath: liveDbPath }).$client;
    try {
      db.exec("INSERT INTO workspaces (id, name, slug, created_at) VALUES ('cli-witness', 'CLI witness', 'cli-witness', '2026-10-13')");
    } finally { db.close(); }
    const before = readFileSync(liveDbPath);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, USERPROFILE: root,
      APPDATA: join(root, "AppData", "Roaming"), XDG_DATA_HOME: join(root, ".local", "share"), XDG_CONFIG_HOME: join(root, ".config"),
      TOVU_SITES_HOME: join(root, "Documents", "Tovu"), TOVU_DESKTOP_USER_DATA_DIR: join(root, "app-data") };
    delete env.TOVU_SITE_DIR;
    delete env.TOVU_SITE_ROOTS;
    delete env.TSX_TSCONFIG_PATH; // the runner's path is cwd-relative; this child runs from the temp root
    const result = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../seed-site.mjs", import.meta.url)), "--site", "selected"], {
      cwd: root, env, encoding: "utf8", timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(liveDbPath), before);
    assert.equal(existsSync(join(liveDir, "content.db")), false);
    const seed = new Database(join(liveDir, "content.seed.db"), { readonly: true, fileMustExist: true });
    try {
      assert.deepEqual(seed.prepare("SELECT name FROM workspaces WHERE id='cli-witness'").get(), { name: "CLI witness" });
      assert.equal(seed.pragma("integrity_check", { simple: true }), "ok");
    } finally { seed.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

/**
 * @file Direct unit test for `seed-site.mjs`'s `findMissingSeedBlobs()` — the build-time guard that
 * refuses to publish a `content.seed.db` whose `asset_blobs` rows point at bytes the seed payload
 * does not actually have (the exact production incident `hydrate-blob-store-from-seed.ts`'s header
 * documents: real rows, missing files, every admin media preview 500ing). Mirrors
 * `generate-seed-content.unit.test.ts`'s precedent — this function is exported specifically so it
 * is importable here without running the rest of the script's live-db-copying `main()`.
 *
 * `asset_blobs.storage_key` is content-addressed (`ws/{workspaceId}/blobs/{shard}/{sha256}`), so
 * `findMissingSeedBlobs()` verifies more than bare existence: the file at that path must be a
 * REGULAR file (not a directory or symlink) whose actual bytes hash to the row's own `sha256`
 * column. The tests below cover all three ways a stale `fs.existsSync()`-only check could be
 * fooled into shipping an unusable "blob": a directory, a symlink, and a wrong-content file.
 *
 * It must ALSO be a file git tracks (2026-09-18). CI and the Fly image build from a git CLONE, so a
 * blob that only ever existed in someone's working tree is absent from the build context no matter
 * how valid it looks locally — the working-tree-only version of this check passed 16 such rows on
 * branch HEAD (see `ADS-memory/reports/2026-09-18-deploy-content-inventory.md` §c). Every temp live
 * dir below is therefore a real `git init` repo, and what is staged in it is the part of the setup
 * that decides pass from fail.
 */

/** A minimal, hermetic `asset_blobs` table — the columns `findMissingSeedBlobs` reads. */
function makeAssetBlobsDb(rows: Array<{ storageKey: string; sha256: string }>): Database.Database {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE asset_blobs (id TEXT PRIMARY KEY, storage_key TEXT NOT NULL, sha256 TEXT NOT NULL)`);
  const insert = db.prepare(`INSERT INTO asset_blobs (id, storage_key, sha256) VALUES (?, ?, ?)`);
  rows.forEach((row, i) => insert.run(`blob-${i}`, row.storageKey, row.sha256));
  return db;
}

/** Runs one git command in `cwd` with the host's global/system config neutralised, so a developer's
 *  own `core.excludesFile`, template dir, or hooks cannot decide what these tests stage. */
function runGit(cwd: string, args: string[]): void {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
  if (result.status !== 0) {
    throw new Error(`test setup: git ${args.join(" ")} failed (status ${result.status}): ${result.stderr}`);
  }
}

/** A temp site dir that IS a git repo — the shape a real `sites/<site>/` has. */
function withTempLiveDir(fn: (liveDir: string) => void): void {
  const liveDir = mkdtempSync(join(tmpdir(), "tovu-seed-site-blob-check-"));
  try {
    runGit(liveDir, ["-c", "init.defaultBranch=main", "init", "-q"]);
    fn(liveDir);
  } finally {
    rmSync(liveDir, { recursive: true, force: true });
  }
}

/** A temp site dir that is NOT a git repo and is not inside one — `tmpdir()` never is. */
function withTempNonGitLiveDir(fn: (liveDir: string) => void): void {
  const liveDir = mkdtempSync(join(tmpdir(), "tovu-seed-site-no-git-"));
  try {
    fn(liveDir);
  } finally {
    rmSync(liveDir, { recursive: true, force: true });
  }
}

/** Stages one uploads file into the temp repo's index — `git ls-files` is what the guard reads. */
function trackUpload(liveDir: string, storageKey: string): void {
  runGit(liveDir, ["add", "--", `uploads/${storageKey}`]);
}

/** Writes `bytes` under `<liveDir>/uploads/ws/<workspaceId>/blobs/<shard>/<sha256>`, matching
 *  `computeBlobStorageKey`'s own template, and returns the resulting row shape. */
function writeUploadFile(liveDir: string, input: { workspaceId: string; bytes: Buffer | string }): { storageKey: string; sha256: string } {
  const bytes = typeof input.bytes === "string" ? Buffer.from(input.bytes) : input.bytes;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = `ws/${input.workspaceId}/blobs/${sha256.slice(0, 2)}/${sha256}`;
  const filePath = join(liveDir, "uploads", ...storageKey.split("/"));
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, bytes);
  return { storageKey, sha256 };
}

test("findMissingSeedBlobs: returns [] when every asset_blobs row has a matching, correctly-hashed, git-tracked uploads file", () => {
  withTempLiveDir((liveDir) => {
    const written = writeUploadFile(liveDir, { workspaceId: "workspace-x", bytes: "real bytes" });
    trackUpload(liveDir, written.storageKey);

    const db = makeAssetBlobsDb([written]);
    try {
      assert.deepEqual(findMissingSeedBlobs(db, liveDir), []);
    } finally {
      db.close();
    }
  });
});

test("findMissingSeedBlobs: REPRODUCES THE INCIDENT — a row whose storage_key has no file is reported, not silently shipped", () => {
  withTempLiveDir((liveDir) => {
    const present = writeUploadFile(liveDir, { workspaceId: "workspace-x", bytes: "present" });
    trackUpload(liveDir, present.storageKey);
    // Deliberately no file written for this key — this is exactly the state
    // `tovu.fly.dev/admin/media` was found in: a real `asset_blobs` row, no corresponding file.
    const missingKey = "ws/workspace-x/blobs/cd/" + "f".repeat(64);

    const db = makeAssetBlobsDb([present, { storageKey: missingKey, sha256: "f".repeat(64) }]);
    try {
      assert.deepEqual(findMissingSeedBlobs(db, liveDir), [{ storageKey: missingKey, reason: "missing" }]);
    } finally {
      db.close();
    }
  });
});

test("findMissingSeedBlobs: REPRODUCES THE DEPLOY GAP — a valid blob that git does not track is reported, because CI builds from a clone", () => {
  withTempLiveDir((liveDir) => {
    // The file is a real, regular file whose bytes hash to the row's own sha256: the working-tree
    // check has nothing to object to, and passed exactly this state 16 times on branch HEAD. It is
    // still unusable to a deploy — `git ls-files` does not list it, so the CI/Fly clone that the
    // Dockerfile copies `uploads/` out of simply does not contain it, and the site boots with media
    // rows whose bytes can never arrive.
    const written = writeUploadFile(liveDir, { workspaceId: "workspace-x", bytes: "on disk, never staged" });
    // Deliberately NOT tracked.

    const db = makeAssetBlobsDb([written]);
    try {
      assert.deepEqual(findMissingSeedBlobs(db, liveDir), [{ storageKey: written.storageKey, reason: "untracked" }]);
    } finally {
      db.close();
    }
  });
});

test("findMissingSeedBlobs: a blob tracked by git but deleted from the working tree is reported, not trusted on the index alone", () => {
  withTempLiveDir((liveDir) => {
    // `git ls-files` lists INDEX entries, so it keeps naming a path whose file has been deleted from
    // disk. The bytes cannot be hashed from the working tree any more, and this guard never reads
    // them back out of git's object store, so the honest answer is "missing" rather than a pass
    // granted purely because the index still mentions it.
    const written = writeUploadFile(liveDir, { workspaceId: "workspace-x", bytes: "staged then deleted" });
    trackUpload(liveDir, written.storageKey);
    rmSync(join(liveDir, "uploads", ...written.storageKey.split("/")));

    const db = makeAssetBlobsDb([written]);
    try {
      assert.deepEqual(findMissingSeedBlobs(db, liveDir), [{ storageKey: written.storageKey, reason: "missing" }]);
    } finally {
      db.close();
    }
  });
});

test("findMissingSeedBlobs: a gitignored blob is reported as untracked, however valid its bytes are", () => {
  withTempLiveDir((liveDir) => {
    // Ignored is a stronger form of untracked: nothing will ever stage it by accident, so a clone is
    // guaranteed not to have it. (The 16 real cases on branch HEAD were NOT ignored — `git
    // check-ignore` returns rc=1 on them — but the deploy outcome is identical either way.)
    writeFileSync(join(liveDir, ".gitignore"), "uploads/\n");
    const written = writeUploadFile(liveDir, { workspaceId: "workspace-x", bytes: "ignored bytes" });

    const db = makeAssetBlobsDb([written]);
    try {
      assert.deepEqual(findMissingSeedBlobs(db, liveDir), [{ storageKey: written.storageKey, reason: "untracked" }]);
    } finally {
      db.close();
    }
  });
});

test("findMissingSeedBlobs: ADVERSARIAL BATCH — one valid, one untracked and one absent row are each reported by their own reason", () => {
  withTempLiveDir((liveDir) => {
    // A mixed batch is the realistic shape (branch HEAD: 26 rows, 13 tracked files, 16 bad). A guard
    // that short-circuits on the first defect, or that lets one good row vouch for the rest, passes
    // every single-row test above and still ships the incident.
    const tracked = writeUploadFile(liveDir, { workspaceId: "workspace-x", bytes: "tracked bytes" });
    trackUpload(liveDir, tracked.storageKey);
    const untracked = writeUploadFile(liveDir, { workspaceId: "workspace-x", bytes: "untracked bytes" });
    const absentKey = "ws/workspace-x/blobs/ab/" + "b".repeat(64);

    const db = makeAssetBlobsDb([tracked, untracked, { storageKey: absentKey, sha256: "b".repeat(64) }]);
    try {
      assert.deepEqual(findMissingSeedBlobs(db, liveDir), [
        { storageKey: untracked.storageKey, reason: "untracked" },
        { storageKey: absentKey, reason: "missing" },
      ]);
    } finally {
      db.close();
    }
  });
});

test("findMissingSeedBlobs: throws rather than passing rows when git cannot answer (live dir is not a git checkout)", () => {
  withTempNonGitLiveDir((liveDir) => {
    // Without git there is no way to tell a blob that will travel from one that will not, and the
    // failure this guard exists to prevent is silent. So it fails loud instead of falling back to
    // the working-tree-only answer that would report this row as fine.
    const written = writeUploadFile(liveDir, { workspaceId: "workspace-x", bytes: "valid but unverifiable" });

    const db = makeAssetBlobsDb([written]);
    try {
      assert.throws(
        () => findMissingSeedBlobs(db, liveDir),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /^seed-site: cannot ask git which files under /);
          assert.match(error.message, /not a git repository/);
          return true;
        }
      );
    } finally {
      db.close();
    }
  });
});

test("findMissingSeedBlobs: returns [] for an empty asset_blobs table, without needing git at all", () => {
  withTempNonGitLiveDir((liveDir) => {
    // Zero rows means nothing can ship without its bytes, so there is nothing to ask git about — and
    // a seed run in a non-checkout directory with no blobs must not fail on that account.
    const db = makeAssetBlobsDb([]);
    try {
      assert.deepEqual(findMissingSeedBlobs(db, liveDir), []);
    } finally {
      db.close();
    }
  });
});

test("findMissingSeedBlobs: REGRESSION — a DIRECTORY at the storage_key path is reported, not accepted as a blob", () => {
  withTempLiveDir((liveDir) => {
    // A directory happens to sit at the exact path a blob file would occupy — e.g. a botched
    // extraction step, or a leftover empty `mkdir -p` from an earlier run. `fs.existsSync()` alone
    // returns true for this; `hydrateBlobStoreFromSeed()`'s runtime traversal skips it (it only
    // picks up `entry.isFile()` dirents), so a row that passes this check because of a directory
    // would ship with permanently missing bytes — this is the exact incident this check exists to
    // prevent, just via a directory instead of an absent path. (An empty directory cannot be staged
    // at all, so the working-tree defect is the only one there is to report.)
    const sha256 = "a".repeat(64);
    const storageKey = `ws/workspace-x/blobs/${sha256.slice(0, 2)}/${sha256}`;
    mkdirSync(join(liveDir, "uploads", ...storageKey.split("/")), { recursive: true });

    const db = makeAssetBlobsDb([{ storageKey, sha256 }]);
    try {
      assert.deepEqual(findMissingSeedBlobs(db, liveDir), [{ storageKey, reason: "missing" }]);
    } finally {
      db.close();
    }
  });
});

test("findMissingSeedBlobs: REGRESSION — a SYMLINK at the storage_key path is reported, even one pointing at valid bytes", () => {
  withTempLiveDir((liveDir) => {
    // The symlink's TARGET has the exact right bytes — proving this is not merely a "the file is
    // unreadable" check. It is still rejected because `hydrateBlobStoreFromSeed()`'s directory walk
    // (Dirent-based `entry.isFile()`) does not pick up symlinks either — shipping one here would
    // pass this build-time check but still be silently skipped by the runtime hydrator, landing the
    // deploy in the exact same "row with no bytes" state this check exists to prevent. Staged on
    // purpose: git tracks symlinks happily, so tracking cannot be what saves this case.
    const bytes = Buffer.from("bytes a symlink points at");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const storageKey = `ws/workspace-x/blobs/${sha256.slice(0, 2)}/${sha256}`;
    const realPath = join(liveDir, "real-target-file");
    writeFileSync(realPath, bytes);
    const linkPath = join(liveDir, "uploads", ...storageKey.split("/"));
    mkdirSync(join(linkPath, ".."), { recursive: true });
    symlinkSync(realPath, linkPath);
    trackUpload(liveDir, storageKey);

    const db = makeAssetBlobsDb([{ storageKey, sha256 }]);
    try {
      assert.deepEqual(findMissingSeedBlobs(db, liveDir), [{ storageKey, reason: "missing" }]);
    } finally {
      db.close();
    }
  });
});

test("findMissingSeedBlobs: REGRESSION — a regular file with the WRONG bytes at the storage_key path is reported, not accepted on path match alone", () => {
  withTempLiveDir((liveDir) => {
    // The path is exactly right; the bytes are not what the row's sha256 (and therefore the key's
    // own hash segment) claims. `fs.existsSync()` cannot see this at all — only a hash comparison
    // against the row's actual content can, which is the whole point of this check existing at
    // build time rather than trusting the filesystem shape alone. Staged on purpose: being tracked
    // must not launder wrong bytes into a pass.
    const claimedSha256 = "c".repeat(64);
    const storageKey = `ws/workspace-x/blobs/${claimedSha256.slice(0, 2)}/${claimedSha256}`;
    const filePath = join(liveDir, "uploads", ...storageKey.split("/"));
    mkdirSync(join(filePath, ".."), { recursive: true });
    writeFileSync(filePath, "these bytes do not hash to claimedSha256");
    trackUpload(liveDir, storageKey);

    const db = makeAssetBlobsDb([{ storageKey, sha256: claimedSha256 }]);
    try {
      assert.deepEqual(findMissingSeedBlobs(db, liveDir), [{ storageKey, reason: "missing" }]);
    } finally {
      db.close();
    }
  });
});

/**
 * `openContentDb` drops `ai_chat_messages`/`assistant_agent_sessions`/`ai_chats` (via
 * `dropEmptyLegacyChatTables`) the moment they are empty — which is every site that has never
 * chatted, including a brand-new one. `pruneTransientTables` (this file) then ran an unconditional
 * `DELETE FROM "<table>"` for each of its `PRUNE_TABLES` entries, so seeding such a site failed with
 * "no such table" even though there was nothing to prune. Reproduces without booting a whole site:
 * `openContentDb` on a bare temp path is enough to leave the live db in the exact missing-tables
 * state `site-title-preservation.integration.test.ts`'s AC-23/AC-24 previously had to work around by
 * recreating the three tables empty with `openChatDb` before calling `seedSite`.
 */
test("seedSite: succeeds against a live db that has never chatted, with explicitly absent legacy chat tables and populated sensitive data", async () => {
  const liveDir = mkdtempSync(join(tmpdir(), "tovu-seed-site-blob-check-"));
  try {
    runGit(liveDir, ["-c", "init.defaultBranch=main", "init", "-q"]);
    const liveDbPath = join(liveDir, "content.db");
    const db = openContentDb({ filePath: liveDbPath }).$client;
    db.exec(`
      DROP TABLE IF EXISTS ai_chat_messages;
      DROP TABLE IF EXISTS assistant_agent_sessions;
      DROP TABLE IF EXISTS ai_chats;
      INSERT INTO posts (id, workspace_id, title, slug, kind, status, body_format, body_json, updated_at, version)
        VALUES ('retained-post', 'ws-test', 'Retained title', 'retained', 'post', 'published', 'doc', '{"type":"doc","content":[]}', '2026-09-30', 1);
      INSERT INTO identity_users (principal_id, workspace_id, username, password_hash, last_login_at)
        VALUES ('user-1', 'ws-test', 'synthetic-user', 'synthetic-hash', '2026-09-30');
      INSERT INTO sessions (id, workspace_id, principal_id, token_hash, created_at, expires_at, ip, user_agent)
        VALUES ('session-1', 'ws-test', 'user-1', 'synthetic-token-hash', '2026-09-30', '2026-10-01', '192.0.2.1', 'synthetic-agent');
      INSERT INTO api_keys (id, workspace_id, principal_id, label, key_hash, prefix, created_at)
        VALUES ('key-1', 'ws-test', 'user-1', 'synthetic-key', 'synthetic-key-hash', 'test_', '2026-09-30');
      -- secrets_vault (unlike the per-store tables it replaced) has a workspaces FK.
      INSERT INTO workspaces (id, name, slug, created_at) VALUES ('ws-test', 'Test', 'ws-test', '2026-09-30');
      INSERT INTO secrets_vault (workspace_id, id, kind, owner_key, label, is_default, revision, meta, sealed_key_id, sealed_ciphertext, sealed_nonce, sealed_alg, created_at, updated_at)
        VALUES ('ws-test', 'synthetic-vault-id', 'site-assistant', 'tovu', '', 0, 1, '{"baseUrl":null,"model":null}', 'synthetic-id', 'synthetic-ciphertext', 'synthetic-nonce', 'aes-256-gcm', '2026-09-30', '2026-09-30');
      INSERT INTO form_definitions (id, workspace_id, name, slug, fields_json, notify_json, created_at, updated_at)
        VALUES ('form-1', 'ws-test', 'Synthetic form', 'synthetic-form', '[]', '{}', '2026-09-30', '2026-09-30');
      INSERT INTO form_submissions (id, workspace_id, form_definition_id, data_json, source_ip, submitted_at)
        VALUES ('submission-1', 'ws-test', 'form-1', '{"email":"synthetic@example.invalid"}', '192.0.2.1', '2026-09-30');
    `);
    for (const name of ["ai_chats", "ai_chat_messages", "assistant_agent_sessions"]) {
      assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(name), undefined);
    }
    db.close();
    const liveBytes = readFileSync(liveDbPath);

    const seedDbPath = join(liveDir, "content.seed.db");
    await seedSite({ siteName: "prune-guard-test", liveDir, liveDbPath, seedDbPath });

    assert.ok(existsSync(seedDbPath), "seedSite must still publish content.seed.db");
    assert.deepEqual(readFileSync(liveDbPath), liveBytes, "seedSite must not mutate the live file");
    const witness = new Database(seedDbPath, { readonly: true, fileMustExist: true });
    try {
      assert.equal(witness.pragma("integrity_check", { simple: true }), "ok");
      assert.deepEqual(witness.prepare("SELECT title, body_json FROM posts WHERE id = 'retained-post'").get(), { title: "Retained title", body_json: '{"type":"doc","content":[]}' });
      assert.deepEqual(witness.prepare("SELECT username, password_hash, last_login_at FROM identity_users WHERE principal_id = 'user-1'").get(), { username: "synthetic-user", password_hash: "synthetic-hash", last_login_at: null });
      for (const name of ["sessions", "api_keys", "secrets_vault", "form_submissions"]) {
        assert.equal((witness.prepare(`SELECT count(*) AS n FROM ${name}`).get() as { n: number }).n, 0, `${name} must be pruned`);
      }
    } finally { witness.close(); }
  } finally {
    rmSync(liveDir, { recursive: true, force: true });
  }
});


test("seedSite: missing and untracked blobs refuse publication and preserve an existing seed", async () => {
  const liveDir = mkdtempSync(join(tmpdir(), "tovu-seed-site-publish-guard-"));
  try {
    runGit(liveDir, ["-c", "init.defaultBranch=main", "init", "-q"]);
    const liveDbPath = join(liveDir, "content.db");
    const seedDbPath = join(liveDir, "content.seed.db");
    const db = openContentDb({ filePath: liveDbPath }).$client;
    const untracked = writeUploadFile(liveDir, { workspaceId: "ws-test", bytes: "valid untracked bytes" });
    const missing = { storageKey: "ws/ws-test/blobs/ff/" + "f".repeat(64), sha256: "f".repeat(64) };
    const insert = db.prepare("INSERT INTO asset_blobs (id, workspace_id, storage_key, sha256, created_by_principal, created_at, status) VALUES (?, 'ws-test', ?, ?, 'synthetic-user', '2026-09-30', 'active')");
    insert.run("untracked", untracked.storageKey, untracked.sha256);
    insert.run("missing", missing.storageKey, missing.sha256);
    db.close();
    const liveBytes = readFileSync(liveDbPath);
    const paths = { siteName: "blob-guard", liveDir, liveDbPath, seedDbPath };
    await assert.rejects(() => seedSite(paths), /2 asset_blobs row\(s\)/);
    assert.equal(existsSync(seedDbPath), false, "no seed may be published for unusable blobs");
    const priorSeed = Buffer.from("previously published seed sentinel");
    writeFileSync(seedDbPath, priorSeed);
    await assert.rejects(() => seedSite(paths), (error: Error) => {
      assert.match(error.message, /\[untracked\]/);
      assert.match(error.message, /\[missing\]/);
      return true;
    });
    assert.deepEqual(readFileSync(seedDbPath), priorSeed);
    assert.deepEqual(readFileSync(liveDbPath), liveBytes);
  } finally { rmSync(liveDir, { recursive: true, force: true }); }
});

test("S2 seed pruning unlinks MCP parents, removes vault/device rows and restore artifacts, and preserves the live database", async () => {
  const fixture = await vaultFixture("sqlite");
  const liveDir = mkdtempSync(join(tmpdir(), "tovu-seed-vault-"));
  try {
    await fixture.kernel.transaction(() => vaultStep.up(fixture.kernel, { note: () => {} }));
    await fixture.kernel.execute(sql`CREATE TABLE _vault_backup_tovu_migrations (id text PRIMARY KEY)`);
    await fixture.kernel.execute(sql`INSERT INTO _vault_backup_tovu_migrations VALUES ('restore-only')`);
    await fixture.kernel.execute(sql`CREATE TABLE ${sql.table('_vault_backup_odd"name')} (value text)`);
    await fixture.kernel.execute(sql`INSERT INTO ${sql.table('_vault_backup_odd"name')} VALUES ('saved-secret')`);
    const liveDbPath = join(liveDir, "content.db");
    const seedDbPath = join(liveDir, "content.seed.db");
    writeFileSync(liveDbPath, sqliteConnectionOf({ kernel: fixture.kernel })!.serialize());
    const before = readFileSync(liveDbPath);
    await seedSite({ siteName: "vault-seed", liveDir, liveDbPath, seedDbPath });
    assert.deepEqual(readFileSync(liveDbPath), before);
    const seed = new Database(seedDbPath, { readonly: true });
    try {
      for (const table of ["secrets_vault", "external_mcp_servers", "external_mcp_tool_approvals", "oauth_device_authorizations",
        "_vault_backup_tovu_migrations", '_vault_backup_odd"name']) {
        const [row] = seed.prepare(`SELECT count(*) AS n FROM "${table.replaceAll('"', '""')}"`).all() as { n: number }[];
        assert.equal(row.n, 0, `${table} must not ship in a seed`);
      }
      assert.equal((seed.prepare("SELECT count(*) AS n FROM workspaces").get() as { n: number }).n, 2);
    } finally { seed.close(); }
  } finally {
    await fixture.kernel.close();
    rmSync(liveDir, { recursive: true, force: true });
  }
});
