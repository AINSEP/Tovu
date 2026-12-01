import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { devSitesHome, prepareDevSitesHome } from "../dev-sites-home.mjs";
import { jiniConsumers, repoRoot as tovuRepoRoot } from "../jini-links.mjs";
import { announceRunningDevSite } from "../dev.mjs";

// No app/server is imported or started. This exercises the actual dev selection adapter.
test("dev keeps the checkout default despite Documents sites, while explicit selection attaches", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dev-sites-home-")));
  try {
    const repoRoot = path.join(root, "repo"), options = { env: {}, homeDir: root };
    fs.mkdirSync(repoRoot);
    assert.throws(() => devSitesHome({ repoRoot }, options), /Site folder is unavailable/);
    const checkout = path.join(repoRoot, "sites", "tovu-dev"); fs.mkdirSync(checkout, { recursive: true });
    fs.writeFileSync(path.join(checkout, "config.json"), "{}"); fs.writeFileSync(path.join(checkout, ".site-meta.json"), "{}");
    const dir = path.join(root, "Documents", "Tovu", "alpha"); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "config.json"), "{}"); fs.writeFileSync(path.join(dir, ".site-meta.json"), "{}");
    fs.writeFileSync(path.join(dir, ".tovu-running.json"), JSON.stringify({ pid: process.pid, port: 3456, app: "Desktop", scheme: "http", started: new Date().toISOString(), token: "fixture" }));
    const selectedDefault = devSitesHome({ repoRoot }, options);
    assert.equal(selectedDefault.dir, path.join(repoRoot, "sites", "tovu-dev"));
    assert.equal(selectedDefault.dbPath, path.join(checkout, "data.nosync", "content.db"));
    const selected = devSitesHome({ repoRoot }, { ...options, env: { TOVU_SITE: "alpha" } });
    assert.equal(selected.dir, dir); assert.equal(selected.running?.port, 3456); assert.equal(selected.running?.app, "Desktop");
    assert.equal(fs.existsSync(path.join(dir, ".tovu-running.json.lock")), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test("Jini linking includes the Desktop consumer that needs the shared home exports", () => {
  const desktop = jiniConsumers({ root: tovuRepoRoot }).find((consumer) => consumer.dir.endsWith(path.join("apps", "desktop")));
  assert.ok(desktop); assert.ok(desktop.names.includes("platform"));
});

test("an existing owner exit explains no server was started and gives the exact alternate-site command", () => {
  const lines = [];
  assert.equal(announceRunningDevSite({ record: { app: "Desktop", scheme: "https", port: 3456 } }, { log: (line) => lines.push(line) }), "https://localhost:3456/admin/");
  assert.deepEqual(lines, [
    "tovu dev: Running in Desktop (port 3456). https://localhost:3456/admin/",
    "tovu dev: Attached to the existing site; no new server started. Choose another site with TOVU_SITE=<site-name> npm run dev.",
  ]);
});

test("explicit dev selection scans the nested default and continues to find old-level sites", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dev-sitesnest-")));
  try {
    const repoRoot = path.join(root, "repo"); fs.mkdirSync(repoRoot);
    for (const [name, dir] of [["nested", path.join(root, "Documents", "Tovu", "sites", "nested")], ["old", path.join(root, "Documents", "Tovu", "old")]]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "config.json"), "{}"); fs.writeFileSync(path.join(dir, ".site-meta.json"), "{}");
      assert.equal(devSitesHome({ repoRoot }, { homeDir: root, env: { TOVU_SITE: name } }).dir, dir);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("stalecard: dev resolves its default in the configured home and refuses a stale themes-only fallback", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "stalecard-dev-home-")));
  try {
    const repoRoot = path.join(root, "repo"), home = path.join(root, "configured-sites");
    const stale = path.join(repoRoot, "sites", "tovu-dev"), moved = path.join(home, "tovu-dev");
    fs.mkdirSync(path.join(stale, "themes"), { recursive: true });
    fs.mkdirSync(moved, { recursive: true });
    fs.writeFileSync(path.join(moved, "config.json"), '{}');
    fs.writeFileSync(path.join(moved, ".site-meta.json"), '{}');
    const options = { homeDir: root, env: { TOVU_SITES_HOME: home } };
    assert.equal(devSitesHome({ repoRoot }, options).dir, moved);
    fs.rmSync(moved, { recursive: true });
    assert.throws(() => devSitesHome({ repoRoot }, options), /Site folder is unavailable/);
    assert.deepEqual(fs.readdirSync(stale), ['themes']);
    fs.rmSync(stale, { recursive: true });
    assert.throws(() => devSitesHome({ repoRoot }, options), /Site folder is unavailable/);
    assert.equal(fs.existsSync(stale), false);
    assert.throws(() => devSitesHome({ repoRoot }, { ...options, env: { ...options.env, TOVU_SITE_DIR: stale } }), /Site folder is unavailable/);
    assert.equal(fs.existsSync(stale), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("a keyless legacy dev site cannot select app-data storage implicitly", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dev-keyless-db-")));
  try {
    const repoRoot = path.join(root, "repo"), dir = path.join(repoRoot, "sites", "tovu-dev"), profile = path.join(root, "profile");
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(profile);
    fs.writeFileSync(path.join(dir, "config.json"), "{}");
    fs.writeFileSync(path.join(dir, ".site-meta.json"), "{}");
    fs.writeFileSync(path.join(profile, "config.json"), JSON.stringify({ databases: "appData" }));
    const env = { TOVU_SITE_DIR: dir, TOVU_DESKTOP_USER_DATA_DIR: profile };
    assert.throws(() => devSitesHome({ repoRoot }, { homeDir: root, env }), /stable siteId/);
    const selected = devSitesHome({ repoRoot }, { homeDir: root, env: { ...env, TOVU_CONTENT_DB: path.join(dir, "explicit.db") } });
    assert.equal(selected.dbPath, path.join(dir, "explicit.db"));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

function scratchFixture({ t }, _options = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dev-scratch-selection-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repoRoot = path.join(root, "repo");
  fs.mkdirSync(repoRoot);
  const calls = [], messages = [];
  const initialize = async input => {
    calls.push(input);
    fs.mkdirSync(input.dir, { recursive: true });
    fs.writeFileSync(path.join(input.dir, "config.json"), "{}");
    fs.writeFileSync(path.join(input.dir, ".site-meta.json"), JSON.stringify({ siteId: "scratch-id" }));
  };
  return { root, repoRoot, calls, messages, options: {
    homeDir: root, scratchRoot: path.join(root, "scratch"), initialize, log: line => messages.push(line),
  } };
}

test("implicit dev selection masks inherited databases and reuses only its private scratch site", async t => {
  const f = scratchFixture({ t });
  const env = { TOVU_CONTENT_DB: "/shared/content.db", TOVU_CHAT_DB: "/shared/chat.db",
    TOVU_DATABASE_JOURNAL_DB: "/shared/journal.db", TOVU_SITES_HOME: "/shared/sites", PATH: "/fixture/bin" };
  const before = { ...env };
  const selected = await prepareDevSitesHome({ repoRoot: f.repoRoot }, { ...f.options, env });
  const dir = path.join(f.root, "scratch/sites/tovu-scratch");
  assert.equal(selected.dir, dir);
  assert.equal(selected.dbPath, path.join(dir, "data.nosync/content.db"));
  assert.equal(selected.running, null);
  assert.deepEqual(selected.env, { ...env, TOVU_SITE: "tovu-scratch", TOVU_SITE_DIR: dir,
    TOVU_SITE_SELECTION_PINNED: "1", TOVU_SITES_HOME: path.dirname(dir), TOVU_SITE_ROOTS: path.dirname(dir),
    TOVU_DESKTOP_USER_DATA_DIR: path.join(f.root, "scratch/profile"),
    TOVU_CONTENT_DB: undefined, TOVU_CHAT_DB: undefined, TOVU_DATABASE_JOURNAL_DB: undefined });
  assert.deepEqual(f.calls, [{ repoRoot: f.repoRoot, dir, env: selected.env }]);
  assert.deepEqual(env, before);
  const again = await prepareDevSitesHome({ repoRoot: f.repoRoot }, { ...f.options, env });
  assert.equal(again.dbPath, selected.dbPath);
  assert.equal(f.calls.length, 1, "an initialized scratch site must not be initialized again");
});

test("failed scratch initialization selects memory and keeps the shared site untouched", async t => {
  const f = scratchFixture({ t });
  const shared = path.join(f.root, "shared");
  fs.mkdirSync(shared);
  fs.writeFileSync(path.join(shared, "content.db"), "owner data");
  const result = await prepareDevSitesHome({ repoRoot: f.repoRoot }, { ...f.options,
    env: { TOVU_CONTENT_DB: path.join(shared, "content.db") },
    initialize: async () => { throw new Error("CLI unavailable"); },
  });
  assert.equal(result.dbPath, ":memory:");
  assert.equal(result.env.TOVU_DB, "memory");
  assert.equal(result.env.TOVU_CONTENT_DB, undefined);
  assert.equal(result.running, null);
  assert.equal(fs.readFileSync(path.join(shared, "content.db"), "utf8"), "owner data");
  assert.equal(f.messages.at(-1), "tovu dev: scratch initialization is unavailable; continuing in memory. Changes will not persist; no existing site database will be migrated.");
});

test("scratch filesystem failure selects memory before invoking the initializer", async t => {
  const f = scratchFixture({ t });
  const blocked = path.join(f.root, "blocked");
  fs.writeFileSync(blocked, "keep");
  const result = await prepareDevSitesHome({ repoRoot: f.repoRoot }, { ...f.options, env: {}, scratchRoot: blocked });
  assert.equal(result.dbPath, ":memory:");
  assert.equal(result.env.TOVU_DB, "memory");
  assert.deepEqual(f.calls, []);
  assert.equal(fs.readFileSync(blocked, "utf8"), "keep");
});

test("explicit directory selection preserves database overrides and does not initialize scratch", async t => {
  const f = scratchFixture({ t });
  const dir = path.join(f.root, "chosen");
  await f.options.initialize({ dir });
  f.calls.length = 0;
  const env = { TOVU_SITE_DIR: dir, TOVU_CONTENT_DB: path.join(dir, "chosen.db"), TOVU_SITE_SELECTION_PINNED: "owner" };
  const result = await prepareDevSitesHome({ repoRoot: f.repoRoot }, { ...f.options, env });
  assert.equal(result.dir, dir);
  assert.equal(result.dbPath, path.join(dir, "chosen.db"));
  assert.deepEqual(result.env, env);
  assert.deepEqual(f.calls, []);
  assert.equal(fs.existsSync(f.options.scratchRoot), false);
});

test("explicit named selection resolves the configured home and pins the child directory", async t => {
  const f = scratchFixture({ t });
  const home = path.join(f.root, "catalog"), dir = path.join(home, "named");
  await f.options.initialize({ dir });
  f.calls.length = 0;
  const result = await prepareDevSitesHome({ repoRoot: f.repoRoot }, { ...f.options, env: { TOVU_SITE: "named", TOVU_SITES_HOME: home } });
  assert.equal(result.dir, dir);
  assert.equal(result.env.TOVU_SITE_SELECTION_PINNED, "1");
  assert.equal(result.env.TOVU_SITE_DIR, dir);
  assert.deepEqual(f.calls, []);
});

test("legacy siteKeyId selects the app-data database while siteId takes precedence", t => {
  const f = scratchFixture({ t });
  const dir = path.join(f.root, "chosen"), profile = path.join(f.root, "profile");
  fs.mkdirSync(dir); fs.mkdirSync(profile);
  fs.writeFileSync(path.join(dir, "config.json"), "{}");
  fs.writeFileSync(path.join(profile, "config.json"), JSON.stringify({ databases: "appData" }));
  const options = { homeDir: f.root, env: { TOVU_SITE_DIR: dir, TOVU_DESKTOP_USER_DATA_DIR: profile } };
  fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteKeyId: "legacy-key" }));
  const legacy = devSitesHome({ repoRoot: f.repoRoot }, options);
  assert.equal(legacy.dbPath, path.join(profile, "databases/legacy-key/content.db"));
  fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteId: "new-id", siteKeyId: "legacy-key" }));
  assert.equal(devSitesHome({ repoRoot: f.repoRoot }, options).dbPath, path.join(profile, "databases/new-id/content.db"));
});

test("a denied scan is reported instead of silently selecting an unavailable fallback", t => {
  const f = scratchFixture({ t });
  const home = path.join(f.root, "catalog"); fs.mkdirSync(home);
  const failure = Object.assign(new Error("catalog scan denied"), { code: "EACCES" });
  const read = fs.readdirSync;
  t.mock.method(fs, "readdirSync", (target, ...options) => {
    if (target === home) throw failure;
    return read(target, ...options);
  });
  assert.throws(() => devSitesHome({ repoRoot: f.repoRoot }, { homeDir: f.root,
    env: { TOVU_SITES_HOME: home, TOVU_SITE_ROOTS: home, TOVU_SITE: "missing" },
  }), error => error === failure);
  assert.equal(fs.existsSync(path.join(f.repoRoot, "sites", "tovu-dev")), false);
});

test("an explicit folder with config but no metadata is refused before a dev child can write", t => {
  const f = scratchFixture({ t });
  const dir = path.join(f.root, "incomplete"); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "config.json"), "{}");
  assert.throws(() => devSitesHome({ repoRoot: f.repoRoot }, { homeDir: f.root, env: { TOVU_SITE_DIR: dir } }), {
    name: "Error", message: `Site folder is unavailable: ${dir}. No development server was started.`,
  });
  assert.deepEqual(fs.readdirSync(dir), ["config.json"]);
});

test("default environment, home and logger ports preserve an explicitly selected site", async t => {
  const f = scratchFixture({ t });
  const dir = path.join(f.root, "explicit"); await f.options.initialize({ dir });
  const override = { TOVU_SITE_DIR: dir, TOVU_CONTENT_DB: path.join(dir, "explicit.db"),
    TOVU_SITES_HOME: path.join(f.root, "home"), TOVU_DESKTOP_USER_DATA_DIR: path.join(f.root, "profile") };
  const previous = Object.fromEntries(Object.keys(override).map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  Object.assign(process.env, override);
  t.mock.method(os, "homedir", () => f.root);
  const messages = [];
  t.mock.method(console, "log", line => messages.push(line));
  const selected = await prepareDevSitesHome({ repoRoot: f.repoRoot });
  assert.equal(selected.dir, dir);
  assert.equal(selected.dbPath, path.join(dir, "explicit.db"));
  assert.equal(devSitesHome({ repoRoot: f.repoRoot }).dir, dir);
  assert.deepEqual(messages, [`tovu dev: site ${dir}; database to migrate: ${path.join(dir, "explicit.db")}`]);
});
