import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { prepareDevSitesHome } from "../dev-sites-home.mjs";
import { applyScratchStackEnv, buildDevChildEnv } from "../dev.mjs";

function initialized(dir, id) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "config.json"), '{}');
  fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteId: id }));
}

test("a clone's implicit dev start migrates a scratch DB instead of the owner's default site", async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dev-scratch-test-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repoRoot = path.join(root, "clone"), owner = path.join(root, "owner-sites", "tovu-dev");
  initialized(owner, "owner-id");
  fs.mkdirSync(repoRoot);
  const env = { TOVU_SITES_HOME: path.dirname(owner), TOVU_CONTENT_DB: path.join(owner, "content.db") };
  const messages = [], initializations = [];
  const options = { env, homeDir: root, scratchRoot: path.join(root, "scratch"), log: line => messages.push(line),
    initialize: async ({ dir, env: childEnv }) => { initializations.push(childEnv); initialized(dir, "scratch-id"); },
  };
  const selected = await prepareDevSitesHome({ repoRoot }, options);
  assert.notEqual(selected.dir, owner);
  assert.equal(selected.env.TOVU_SITE_DIR, selected.dir);
  assert.notEqual(selected.env.TOVU_CONTENT_DB, env.TOVU_CONTENT_DB);
  assert.equal(buildDevChildEnv({ parent: env, env: selected.env }).TOVU_CONTENT_DB, undefined);
  assert.ok(selected.env.TOVU_DESKTOP_USER_DATA_DIR.startsWith(options.scratchRoot));
  assert.equal(selected.env.TOVU_SITE_SELECTION_PINNED, "1");
  assert.equal(initializations.length, 1);
  assert.ok(messages.some(line => line.includes("scratch") && line.includes("content.db")));
  assert.deepEqual(fs.readdirSync(owner).sort(), [".site-meta.json", "config.json"]);
  const again = await prepareDevSitesHome({ repoRoot }, options);
  assert.equal(again.dir, selected.dir);
  assert.equal(initializations.length, 1);
  assert.equal(env.TOVU_SITE_DIR, undefined);
});

test("both dev launchers prepare the selection before starting a writing API child", () => {
  for (const file of ["dev.mjs", "dev-server.mjs"]) {
    const source = fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.ok(source.includes("await prepareDevSitesHome({ repoRoot"));
    assert.ok(source.includes("selectedSite.env"));
  }
});

test("a scratch initialization failure warns and degrades to memory without selecting an owner DB", async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dev-scratch-failure-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const messages = [];
  const selected = await prepareDevSitesHome({ repoRoot: root }, { env: {}, homeDir: root,
    scratchRoot: path.join(root, "scratch"), initialize: async () => { throw new Error("initializer unavailable"); },
    log: line => messages.push(line),
  });
  assert.equal(selected.env.TOVU_DB, "memory");
  assert.equal(selected.dbPath, ":memory:");
  assert.equal(selected.running, null);
  assert.ok(messages.some(line => line.includes("will not persist")));
});

test("two checkouts with the same home get distinct default scratch databases", async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dev-checkouts-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const selections = [];
  for (const name of ["one", "two"]) {
    const repoRoot = path.join(root, name); fs.mkdirSync(repoRoot);
    const selected = await prepareDevSitesHome({ repoRoot }, { env: {}, homeDir: root, log: () => {},
      initialize: async ({ dir }) => { initialized(dir, `scratch-${name}`); },
    });
    t.after(() => fs.rmSync(path.dirname(selected.env.TOVU_DESKTOP_USER_DATA_DIR), { recursive: true, force: true }));
    selections.push(selected);
  }
  assert.notEqual(selections[0].dbPath, selections[1].dbPath);
  assert.notEqual(selections[0].env.TOVU_DESKTOP_USER_DATA_DIR, selections[1].env.TOVU_DESKTOP_USER_DATA_DIR);
});

test("explicit development site selections retain their site and announce the DB target", async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dev-explicit-test-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "sites", "chosen"); initialized(dir, "chosen-id");
  for (const selection of [{ TOVU_SITE: "chosen", TOVU_SITES_HOME: path.dirname(dir) }, { TOVU_SITE_DIR: dir }]) {
    const messages = [];
    const selected = await prepareDevSitesHome({ repoRoot: root }, { env: selection, homeDir: root,
      initialize: () => assert.fail("explicit site must not be initialized"), log: line => messages.push(line),
    });
    assert.equal(selected.dir, dir);
    assert.equal(selected.env.TOVU_SITE_DIR, dir);
    assert.ok(messages.some(line => line.includes("content.db")));
  }
});

test("a scratch stack drops the inherited site and public URL, so dev selects its scratch site", () => {
  const env = { TOVU_SITE: "owner", TOVU_SITE_DIR: "/owner", TOVU_PUBLIC_URL: "https://localhost:3000", PORT: "3200" };
  applyScratchStackEnv({ env });
  assert.deepEqual(env, { PORT: "3200", TOVU_ADMIN_DEV_PORT: "5373", JINI_AGENT_DAEMON_PORT: "4419" });
});

const SHELL_SITE_VALUES = {
  TOVU_SITE_KEY: "real-key", TOVU_SITE_ID: "real-id", TOVU_MEDIA_UPLOADS_DIR: "/owner/uploads",
  TOVU_CHAT_ATTACHMENTS_DIR: "/owner/attachments", TOVU_THEMES_DIR: "/owner/themes", TOVU_EXPORT_DIR: "/owner/export",
  TOVU_PUBLISH_DIR: "/owner/publish", TOVU_SOURCE_CONTROL_EXPORT_DIR: "/owner/source",
  ANALYTICS_ROOT_KEY_SEED: "real-seed",
};

test("a scratch stack takes no site key, folder or secret from the shell, and keeps how-to-run settings", () => {
  const settings = { TOVU_HOST: "127.0.0.1", TOVU_DISABLE_DEV_TLS: "1", TOVU_DEV_OWNER_SIGNIN: "1", PATH: "/bin" };
  const env = { ...SHELL_SITE_VALUES, ...settings, TOVU_ADMIN_PASSWORD: "real", TOVU_SOME_NEW_SITE_DIR: "/owner" };
  applyScratchStackEnv({ env });
  assert.deepEqual(env, { ...settings, PORT: "3100", TOVU_ADMIN_DEV_PORT: "5373", JINI_AGENT_DAEMON_PORT: "4419" });
});

test("the implicit scratch site masks the shell's site key and data folders", async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dev-scratch-values-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const initializations = [];
  const selected = await prepareDevSitesHome({ repoRoot: root }, { env: { ...SHELL_SITE_VALUES }, homeDir: root,
    scratchRoot: path.join(root, "scratch"), log: () => {},
    initialize: async ({ dir, env }) => { initializations.push(env); initialized(dir, "scratch-id"); },
  });
  const child = buildDevChildEnv({ parent: SHELL_SITE_VALUES, env: selected.env });
  const { TOVU_SITE_KEY: shellKey, ...folders } = SHELL_SITE_VALUES;
  assert.notEqual(child.TOVU_SITE_KEY, shellKey);
  assert.notEqual(initializations[0].TOVU_SITE_KEY, shellKey);
  for (const name of Object.keys(folders)) {
    assert.equal(child[name], undefined, name);
    assert.equal(initializations[0][name], undefined, name);
  }
});

/** One implicit start in a fresh checkout, with `meta` already on disk for an older scratch site. */
async function startScratch(t, { meta } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dev-scratch-key-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "scratch", "sites", "tovu-scratch"), metaFile = path.join(dir, ".site-meta.json");
  if (meta) {
    initialized(dir, meta.siteId);
    fs.writeFileSync(metaFile, JSON.stringify(meta));
  }
  const start = () => prepareDevSitesHome({ repoRoot: root }, { env: {}, homeDir: root,
    scratchRoot: path.join(root, "scratch"), log: () => {}, initialize: async () => { initialized(dir, "scratch-id"); },
  });
  return { start, readMeta: () => JSON.parse(fs.readFileSync(metaFile, "utf8")) };
}

test("the implicit scratch site keeps a key of its own instead of falling back to the shared one", async t => {
  const { start, readMeta } = await startScratch(t);
  const first = await start();
  assert.match(first.env.TOVU_SITE_KEY, /^[0-9a-f]{64}$/);
  assert.equal((await start()).env.TOVU_SITE_KEY, first.env.TOVU_SITE_KEY);
  assert.deepEqual(readMeta(), { siteId: "scratch-id" });
});

test("a scratch site made before it had its own key gets a new key name, once", async t => {
  const { start, readMeta } = await startScratch(t, { meta: { siteId: "old-id", siteKeyFingerprint: "old" } });
  await start();
  const renamed = readMeta();
  assert.equal(renamed.siteId, "old-id");
  assert.notEqual(renamed.siteKeyId, undefined);
  assert.notEqual(renamed.siteKeyId, "old-id");
  assert.equal(renamed.siteKeyFingerprint, undefined);
  await start();
  assert.deepEqual(readMeta(), renamed);
});
