import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  assertContentDbFileName,
  builtInContentSeedDbPath,
  defaultContentDbPath,
  defaultDatabaseJournalDbPath,
  defaultChatDbPath,
  builtInSeedUploadsDir,
  mediaUploadsDir,
  isInsideAny,
  pluginsInstallDir,
  resolveExportOutputRootDir,
  resolvePublishOutputRootDir,
  resolveShareDirectory,
  resolveSiteStoragePaths,
  resolveSourceControlExportRootDir,
  siteDir,
  siteThemesDir,
} from "../site-paths.js";
// C07 cut: builtInThemesDir folded into the stockThemesDir owner (same formula).
import { stockThemesDir } from "../../../../platform/site-dir/product-root.js";

/**
 * @file The `<site>/...` path resolvers the composition roots call: each roots its default at the
 * site dir it is GIVEN (the booted `siteBinding.dir`), and its own `TOVU_*_DIR` env var still wins.
 * `env` is the injected port, so no case here touches `process.env`.
 */

const SITE = path.join(path.sep, "srv", "site-a");
const NO_ENV: NodeJS.ProcessEnv = {};

const ROOTED_RESOLVERS = [
  { name: "resolveExportOutputRootDir", resolve: resolveExportOutputRootDir, envVar: "TOVU_EXPORT_DIR", subpath: ["out", "export"] },
  { name: "resolvePublishOutputRootDir", resolve: resolvePublishOutputRootDir, envVar: "TOVU_PUBLISH_DIR", subpath: ["out", "publish"] },
  { name: "resolveSourceControlExportRootDir", resolve: resolveSourceControlExportRootDir, envVar: "TOVU_SOURCE_CONTROL_EXPORT_DIR", subpath: ["out", "source-control-export"] },
  { name: "pluginsInstallDir", resolve: pluginsInstallDir, envVar: "TOVU_PLUGINS_DIR", subpath: ["plugins"] },
] as const;

for (const { name, resolve, envVar, subpath } of ROOTED_RESOLVERS) {
  test(`${name}: defaults under the given site dir, not siteDir()`, () => {
    assert.equal(resolve({ siteDir: SITE }, { env: NO_ENV }), path.join(SITE, ...subpath));
  });

  test(`${name}: ${envVar} wins over the site dir, resolved to an absolute path`, () => {
    assert.equal(resolve({ siteDir: SITE }, { env: { [envVar]: "relative/override" } }), path.resolve("relative/override"));
  });

  test(`${name}: env defaults to process.env`, () => {
    const expected = process.env[envVar] !== undefined ? path.resolve(process.env[envVar]) : path.join(SITE, ...subpath);
    assert.equal(resolve({ siteDir: SITE }), expected);
  });
}

const DEFAULTED_RESOLVERS = [
  { name: "mediaUploadsDir", resolve: mediaUploadsDir, envVar: "TOVU_MEDIA_UPLOADS_DIR", subpath: "uploads" },
  { name: "siteThemesDir", resolve: siteThemesDir, envVar: "TOVU_THEMES_DIR", subpath: "themes" },
] as const;

for (const { name, resolve, envVar, subpath } of DEFAULTED_RESOLVERS) {
  test(`${name}: a given site dir roots the default`, () => {
    assert.equal(resolve({ siteDir: SITE, env: NO_ENV }), path.join(SITE, subpath));
  });

  test(`${name}: with no site dir it falls back to this process's siteDir()`, () => {
    assert.equal(resolve({ env: NO_ENV }), path.join(siteDir(), subpath));
  });

  test(`${name}: ${envVar} wins verbatim over the site dir`, () => {
    assert.equal(resolve({ siteDir: SITE, env: { [envVar]: "/elsewhere" } }), "/elsewhere");
  });

  test(`${name}: zero-arg call reads process.env and siteDir()`, () => {
    assert.equal(resolve(), process.env[envVar] ?? path.join(siteDir(), subpath));
  });
}

test("builtInContentSeedDbPath / builtInSeedUploadsDir: keyed by the site name they are given", () => {
  assert.equal(path.basename(path.dirname(builtInContentSeedDbPath({ siteName: "site-a" }))), "site-a");
  assert.equal(path.basename(builtInContentSeedDbPath({ siteName: "site-a" })), "content.seed.db");
  assert.equal(path.basename(path.dirname(builtInSeedUploadsDir({ siteName: "site-a" }))), "site-a");
  assert.equal(path.basename(builtInSeedUploadsDir({ siteName: "site-a" })), "uploads");
});

// Hardwiring audit #19: the chat-attachment directory used to be derived from
// `defaultContentDbPath()` (`TOVU_CONTENT_DB ?? siteDir()`) inside the resolver itself, so it named
// the env/cwd site whatever content DB the caller had actually booted. Each case below hands it a
// booted path no env resolution produces, under an EMPTY env.
test("resolveSiteStoragePaths: attachments stay in the given site directory", () => {
  assert.equal(
    resolveSiteStoragePaths({ contentDbPath: path.join(SITE, "content.db"), siteDir: SITE, uploadsDir: "/media" }, { env: NO_ENV }).chatAttachmentsDir,
    path.join(SITE, "uploads", "chat-attachments"),
  );
});

test("resolveSiteStoragePaths: TOVU_CHAT_ATTACHMENTS_DIR wins over the site directory", () => {
  assert.equal(
    resolveSiteStoragePaths({ contentDbPath: path.join(SITE, "content.db"), siteDir: SITE, uploadsDir: "/media" }, { env: { TOVU_CHAT_ATTACHMENTS_DIR: "/staging" } }).chatAttachmentsDir,
    "/staging",
  );
});

// 1cffdf3cf decouples database placement from the served site: uploads stay in the site.
test("resolveSiteStoragePaths: reports the booted content DB and uploads root, and anchors chat attachments to that DB", () => {
  const dbPath = path.join(path.sep, "elsewhere", "site-a.db");
  assert.deepEqual(resolveSiteStoragePaths({ contentDbPath: dbPath, siteDir: SITE, uploadsDir: path.join(SITE, "media") }, { env: NO_ENV }), {
    contentDbPath: dbPath,
    mediaUploadsDir: path.join(SITE, "media"),
    chatAttachmentsDir: path.join(SITE, "uploads", "chat-attachments"),
  });
});

test("resolveSiteStoragePaths: an in-memory content DB anchors chat attachments to the served site dir, never the cwd", () => {
  assert.equal(
    resolveSiteStoragePaths({ contentDbPath: ":memory:", siteDir: SITE, uploadsDir: path.join(SITE, "uploads") }, { env: NO_ENV }).chatAttachmentsDir,
    path.join(SITE, "uploads", "chat-attachments"),
  );
});

test("assertContentDbFileName: both driver in-memory names pass through untouched", () => {
  assert.equal(assertContentDbFileName({ dbPath: ":memory:" }), ":memory:");
  assert.equal(assertContentDbFileName({ dbPath: "" }), "");
});

test("assertContentDbFileName: a disk path must be a file named content.db, and a file: URI is never exempt", () => {
  assert.equal(assertContentDbFileName({ dbPath: path.join(SITE, "content.db") }), path.join(SITE, "content.db"));
  assert.throws(() => assertContentDbFileName({ dbPath: path.join(SITE, "site.db") }), {
    message: `Give each database its own folder, named content.db: move ${path.join(SITE, "site.db")} to <its own folder>/content.db and point TOVU_CONTENT_DB at that file.`,
  });
  assert.throws(() => assertContentDbFileName({ dbPath: "file:content.db" }), /move file:content\.db to <its own folder>\/content\.db/);
});

/** Run `body` with TOVU_CHAT_DB set to `value` (or removed), restoring the runner's own value after. */
function withChatDbEnv<T>(value: string | undefined, body: () => T): T {
  const saved = process.env.TOVU_CHAT_DB;
  if (value === undefined) delete process.env.TOVU_CHAT_DB; else process.env.TOVU_CHAT_DB = value;
  try { return body(); } finally {
    if (saved === undefined) delete process.env.TOVU_CHAT_DB; else process.env.TOVU_CHAT_DB = saved;
  }
}

test("defaultChatDbPath: TOVU_CHAT_DB wins verbatim over the content DB it is given", () => {
  assert.equal(withChatDbEnv("/chat/override.db", () => defaultChatDbPath({}, { contentDbPath: path.join(SITE, "content.db") })), "/chat/override.db");
});

test("defaultChatDbPath: an in-memory content DB keeps chat.db beside its own (relative) name, never a site lookup", t => {
  // The working directory holds unreadable site metadata: a site lookup for `:memory:` would read it and throw.
  const cwd = mkdtempSync(path.join(tmpdir(), "chat-db-cwd-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(path.join(cwd, ".site-meta.json"), "{ not json");
  const previous = process.cwd();
  process.chdir(cwd);
  try {
    assert.equal(withChatDbEnv(undefined, () => defaultChatDbPath({}, { contentDbPath: ":memory:" })), "chat.db");
  } finally { process.chdir(previous); }
  assert.equal(withChatDbEnv(undefined, () => defaultChatDbPath({}, { contentDbPath: "file:/srv/mem/content.db?mode=memory" })), path.join("file:/srv/mem", "chat.db"));
});

test("resolveShareDirectory: an in-memory database puts ops/shares under the served site dir, created private", t => {
  const site = mkdtempSync(path.join(tmpdir(), "share-dir-"));
  t.after(() => rmSync(site, { recursive: true, force: true }));
  const shares = resolveShareDirectory({ siteDir: site, dbPath: ":memory:", contentRoots: [path.join(site, "public")] });
  assert.equal(shares, path.join(realpathSync(site), "ops", "shares"));
  assert.equal(statSync(shares).mode & 0o777, 0o700);
});

test("resolveShareDirectory: refuses a share folder inside a served content root before creating it", t => {
  const site = mkdtempSync(path.join(tmpdir(), "share-dir-"));
  t.after(() => rmSync(site, { recursive: true, force: true }));
  assert.throws(() => resolveShareDirectory({ siteDir: site, dbPath: ":memory:", contentRoots: [site] }), {
    message: "A site's ops/shares must not be inside a served content folder; give its database its own folder.",
  });
  assert.equal(existsSync(path.join(site, "ops")), false);
});

function withPathEnvironment<T>({ env, run }: { env: NodeJS.ProcessEnv; run: () => T }, _options = {}): T {
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  try { return run(); } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

test("stock seed and theme overrides stay independent of the site's writable theme tree", () => {
  withPathEnvironment({ env: { TOVU_STOCK_THEMES_DIR: "stock-themes", TOVU_STOCK_CONTENT_SEED_DIR: "stock-seeds", TOVU_THEMES_DIR: "edited-themes" }, run: () => {
    assert.equal(stockThemesDir(), "stock-themes");
    assert.equal(siteThemesDir(), "edited-themes");
    assert.equal(builtInContentSeedDbPath({ siteName: "client-b" }), path.join("stock-seeds", "client-b", "content.seed.db"));
    assert.equal(builtInSeedUploadsDir({ siteName: "client-b" }), path.join("stock-seeds", "client-b", "uploads"));
  } });
});

test("content and journal defaults preserve separate overrides and derive the journal from the chosen DB", () => {
  const contentDbPath = path.join(SITE, "private-db", "content.db");
  withPathEnvironment({ env: { TOVU_CONTENT_DB: contentDbPath, TOVU_DATABASE_JOURNAL_DB: undefined }, run: () => {
    assert.equal(defaultContentDbPath(), contentDbPath);
    assert.equal(defaultDatabaseJournalDbPath(), path.join(SITE, "private-db", "ops", "database-journal.db"));
    assert.equal(defaultDatabaseJournalDbPath({}, { contentDbPath: path.join(SITE, "other", "content.db") }), path.join(SITE, "other", "ops", "database-journal.db"));
  } });
  withPathEnvironment({ env: { TOVU_CONTENT_DB: contentDbPath, TOVU_DATABASE_JOURNAL_DB: "separate-journal.db" }, run: () => {
    assert.equal(defaultDatabaseJournalDbPath(), "separate-journal.db");
    assert.equal(defaultContentDbPath(), contentDbPath);
  } });
});

test("containment matches roots and descendants but refuses prefix siblings, including a later matching root", t => {
  const root = mkdtempSync(path.join(tmpdir(), "path-containment-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const publicRoot = path.join(root, "public");
  const roots = [path.join(root, "first"), publicRoot, path.join(root, "last")];
  assert.equal(isInsideAny({ target: publicRoot, roots }), true);
  assert.equal(isInsideAny({ target: path.join(publicRoot, "nested", "asset"), roots }), true);
  assert.equal(isInsideAny({ target: path.join(root, "last", "asset"), roots }), true);
  assert.equal(isInsideAny({ target: path.join(root, "public-copy", "asset"), roots }), false);
  assert.equal(isInsideAny({ target: root, roots }), false);
  assert.equal(isInsideAny({ target: publicRoot, roots: [] }), false);
});

test("share storage follows the disk DB and refuses a content root's symlink alias before creating ops", t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "share-realpath-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const databaseDir = path.join(root, "database");
  const alias = path.join(root, "public-alias");
  mkdirSync(databaseDir);
  symlinkSync(databaseDir, alias, "dir");
  const required = { siteDir: path.join(root, "served-site"), dbPath: path.join(databaseDir, "content.db"), contentRoots: [alias] };
  assert.throws(() => resolveShareDirectory(required), {
    message: "A site's ops/shares must not be inside a served content folder; give its database its own folder.",
  });
  assert.equal(existsSync(path.join(databaseDir, "ops")), false);
  assert.equal(resolveShareDirectory({ ...required, contentRoots: [] }), path.join(realpathSync(databaseDir), "ops", "shares"));
  assert.equal(existsSync(path.join(root, "served-site")), false);
});
