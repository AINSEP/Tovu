/** Persisted Tovu discovery roots reuse the durable JSON owner and survive MRU/card changes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSiteFolders } from './site-folders.ts';
import { createSitesWorkspace } from './shared-sites.ts';

function fixture(t: test.TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-site-folders-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const statePath = path.join(dir, 'profile', 'desktop-state.json');
  const root = path.join(dir, 'Documents', 'sites');
  fs.mkdirSync(root, { recursive: true });
  return { dir, root, statePath };
}

test('broad filesystem, home and volume roots are refused before saving shared settings', (t) => {
  const { dir, statePath } = fixture(t);
  const workspace = createSitesWorkspace({}, { homeDir: dir, env: {}, cwd: dir, platform: 'linux', sourceRoots: [] });
  const folders = createSiteFolders({ statePath, workspace });
  for (const root of ['/', dir, '~', '/Volumes', '/Volumes/Remote', '\\\\server\\share', 'C:\\']) {
    assert.throws(() => folders.add({ root }), {
      message: `Sites folder is too broad: ${root}. Choose a specific folder containing your Tovu websites.`,
    });
  }
  assert.deepEqual(folders.read({}).extraRoots, []);
  assert.equal(fs.existsSync(path.join(path.dirname(statePath), 'desktop-site-folders.json')), false);
});

test('a symlink to the home directory cannot bypass the broad-root refusal', (t) => {
  const { dir, root, statePath } = fixture(t), alias = path.join(root, 'home-alias');
  fs.symlinkSync(dir, alias, 'dir');
  const workspace = createSitesWorkspace({}, { homeDir: dir, env: {}, cwd: dir, platform: 'linux', sourceRoots: [] });
  assert.throws(() => createSiteFolders({ statePath, workspace }).add({ root: alias }), {
    message: `Sites folder is too broad: ${dir}. Choose a specific folder containing your Tovu websites.`,
  });
});


test('a missing saved extra root remains visible and removable', (t) => {
  const { dir, root, statePath } = fixture(t);
  const workspace = createSitesWorkspace({}, { homeDir: dir, env: {}, cwd: dir, platform: 'linux', sourceRoots: [] });
  const folders = createSiteFolders({ statePath, workspace });
  folders.add({ root });
  fs.rmdirSync(root);
  assert.deepEqual(folders.read({}).extraRoots, [root]);
  folders.remove({ root });
  assert.deepEqual(folders.read({}).extraRoots, []);
});

test('desktop imports profile roots once and edits the shared web config without further legacy writes', async (t) => {
  const { createSitesWorkspace } = await import('./shared-sites.ts');
  const { dir, root, statePath } = fixture(t);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const legacy = path.join(path.dirname(statePath), 'desktop-site-folders.json');
  const bytes = JSON.stringify({ creationRoots: [root], extraRoots: [] }); fs.writeFileSync(legacy, bytes);
  const options = { homeDir: dir, cwd: dir, env: {}, platform: 'linux' as const, sourceRoots: [] };
  const web = createSitesWorkspace({}, options), desktop = createSitesWorkspace({}, options);
  const folders = createSiteFolders({ statePath, workspace: desktop });
  assert.deepEqual(web.config({}).siteRoots, [root]);
  const extra = path.join(dir, 'Documents', 'extra'); fs.mkdirSync(extra); folders.add({ root: extra });
  assert.deepEqual(web.config({}).siteRoots, [root, extra]);
  web.updateConfig({ patch: { databases: 'appData', sitesHome: path.join(dir, 'new-home') } });
  assert.equal(folders.read({}).databases, 'appData'); assert.equal(folders.read({}).home, path.join(dir, 'new-home'));
  folders.remove({ root });
  createSiteFolders({ statePath, workspace: createSitesWorkspace({}, options) });
  assert.deepEqual(web.config({}).siteRoots, [extra]);
  assert.equal(fs.readFileSync(legacy, 'utf8'), bytes); assert.equal(fs.existsSync(statePath), false);
});

test("damaged legacy settings cannot stop shared discovery and are quarantined before marking import", async (t) => {
  const { createSitesWorkspace } = await import("./shared-sites.ts");
  const { dir, statePath } = fixture(t); fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const legacy = path.join(path.dirname(statePath), "desktop-site-folders.json"); fs.writeFileSync(legacy, "{broken");
  const workspace = createSitesWorkspace({}, { homeDir: dir, cwd: dir, env: {}, platform: "linux", sourceRoots: [] });
  const folders = createSiteFolders({ statePath, workspace });
  assert.deepEqual(folders.read({}).extraRoots, []);
  assert.equal(workspace.registry({}).hasMigration({ migration: "desktop-roots-config-v1" }), true);
  const backup = fs.readdirSync(path.dirname(legacy)).find((name) => name.startsWith("desktop-site-folders.json.corrupt-"));
  assert.ok(backup); assert.equal(fs.readFileSync(path.join(path.dirname(legacy), backup), "utf8"), "{broken");
});


test("deskfx S2: default/home roots never become removable extras and last removal restores implicit config", async (t) => {
  const { createSitesWorkspace } = await import("./shared-sites.ts");
  const { dir, root, statePath } = fixture(t);
  const workspace = createSitesWorkspace({}, { homeDir: dir, env: {}, cwd: dir, platform: "linux", sourceRoots: [root] });
  workspace.updateConfig({ patch: { databases: "appData" } });
  const before = fs.readFileSync(workspace.config({}).configPath, "utf8");
  const folders = createSiteFolders({ statePath, workspace });
  assert.deepEqual(folders.read({}).extraRoots, []);
  const extra = path.join(dir, "Documents", "extra"); fs.mkdirSync(extra);
  folders.add({ root: extra }); folders.add({ root: root });
  assert.deepEqual(folders.read({}).extraRoots, [extra]);
  assert.deepEqual(JSON.parse(fs.readFileSync(workspace.config({}).configPath, "utf8")).siteRoots, [extra]);
  folders.remove({ root: extra });
  assert.equal(fs.readFileSync(workspace.config({}).configPath, "utf8"), before);
  assert.ok(folders.read({}).roots.includes(root)); assert.ok(folders.read({}).roots.includes(workspace.home({})));
  assert.deepEqual(folders.read({}).extraRoots, []);
});

test("deskfx S3: refuses user collection roots but allows a specific sites home", async (t) => {
  const { assertSpecificSiteRoot } = await import("./site-scan-policy.ts");
  const { dir } = fixture(t); const homeDir = path.join(dir, "owner");
  for (const root of ["/Users", "/home", homeDir, "~", "~/Documents", "~/Downloads", "~/Desktop", ...["Documents", "Downloads", "Desktop", "Pictures", "Music", "Library"].map((name) => path.join(homeDir, name))]) {
    assert.throws(() => assertSpecificSiteRoot({ root }, { homeDir }), /Sites folder is too broad/);
  }
  assert.doesNotThrow(() => assertSpecificSiteRoot({ root: path.join(homeDir, "Documents", "Tovu") }, { homeDir }));
});


test("deskfx S2: removing the only extra restores a previously absent shared config file", async (t) => {
  const { createSitesWorkspace } = await import("./shared-sites.ts");
  const { dir, root, statePath } = fixture(t);
  const workspace = createSitesWorkspace({}, { homeDir: dir, env: {}, cwd: dir, platform: "linux", sourceRoots: [root] });
  const folders = createSiteFolders({ statePath, workspace });
  const file = workspace.config({}).configPath; assert.equal(fs.existsSync(file), false);
  const extra = path.join(dir, "Documents", "extra"); fs.mkdirSync(extra);
  folders.add({ root: extra }); assert.equal(fs.existsSync(file), true);
  folders.remove({ root: extra }); assert.equal(fs.existsSync(file), false);
  assert.deepEqual(folders.read({}).extraRoots, []); assert.ok(folders.read({}).roots.includes(root));
});

test("shared settings: the one-time import also adopts the parent folders of sites this app created", async (t) => {
  const { createSitesWorkspace } = await import("./shared-sites.ts");
  const { dir, root, statePath } = fixture(t);
  const options = { homeDir: dir, cwd: dir, env: {}, platform: "linux" as const, sourceRoots: [] };
  const workspace = createSitesWorkspace({}, options);
  createSiteFolders({ statePath, workspace, createdSiteDirs: () => [path.join(root, "made-here")] });
  assert.deepEqual(createSitesWorkspace({}, options).config({}).siteRoots, [root]);
  assert.equal(workspace.registry({}).hasMigration({ migration: "desktop-roots-config-v1" }), true);
});

test("shared settings: an import that cannot complete warns, keeps the port usable, and retries next boot", async (t) => {
  const { createSitesWorkspace } = await import("./shared-sites.ts");
  const { dir, root, statePath } = fixture(t);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(statePath), "desktop-site-folders.json"), JSON.stringify({ creationRoots: [root], extraRoots: [] }));
  const real = createSitesWorkspace({}, { homeDir: dir, cwd: dir, env: {}, platform: "linux", sourceRoots: [] });
  // The real workspace, except that saving the imported roots fails (e.g. a locked or full disk).
  const workspace = { ...real, updateRoots: () => { throw new Error("settings write failed boom tovu_ak_0123456789ab.SECRETSECRETSECRETSECRET"); } };
  const warn = t.mock.method(console, "warn", () => {});
  const folders = createSiteFolders({ statePath, workspace });
  assert.equal(warn.mock.callCount(), 1);
  const log = warn.mock.calls[0]?.arguments.join(" ") ?? "";
  assert.match(log, /legacy sites folder import could not complete; using shared settings and retrying next boot/);
  assert.match(log, /settings write failed boom/);
  assert.match(log, /site-folders\.test\.ts/);
  assert.doesNotMatch(log, /SECRETSECRETSECRETSECRET/);
  assert.equal(workspace.registry({}).hasMigration({ migration: "desktop-roots-config-v1" }), false, "not marked, so the next boot retries");
  assert.equal(typeof folders.add, "function");
});


test("shared settings: adding a regular file reports the real folder error and saves nothing", async (t) => {
  const { createSitesWorkspace } = await import("./shared-sites.ts");
  const { dir, statePath } = fixture(t);
  const file = path.join(dir, "Documents", "not-a-folder");
  fs.writeFileSync(file, "");
  const options = { homeDir: dir, cwd: dir, env: {}, platform: "linux" as const, sourceRoots: [] };
  const folders = createSiteFolders({ statePath, workspace: createSitesWorkspace({}, options) });
  assert.throws(() => folders.add({ root: file }), { message: `Sites folder is not a directory: ${file}` });
  assert.deepEqual(createSitesWorkspace({}, options).config({}).siteRoots, []);
});


test("shared settings: a created site's folder is remembered once, and never when it is already a root", async (t) => {
  const { createSitesWorkspace } = await import("./shared-sites.ts");
  const { dir, root, statePath } = fixture(t);
  const options = { homeDir: dir, cwd: dir, env: {}, platform: "linux" as const, sourceRoots: [] };
  const folders = createSiteFolders({ statePath, workspace: createSitesWorkspace({}, options) });
  folders.rememberCreated({ siteDir: path.join(root, "first") });
  assert.deepEqual(createSitesWorkspace({}, options).config({}).siteRoots, [root]);
  const configPath = createSitesWorkspace({}, options).config({}).configPath;
  const before = fs.readFileSync(configPath, "utf8");
  folders.rememberCreated({ siteDir: path.join(root, "second") });
  assert.equal(fs.readFileSync(configPath, "utf8"), before, "an existing root is not rewritten");
});


test("shared settings: damaged legacy bytes that cannot be preserved leave the import unmarked for a retry", async (t) => {
  const { createSitesWorkspace } = await import("./shared-sites.ts");
  const { dir, statePath } = fixture(t);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const legacy = path.join(path.dirname(statePath), "desktop-site-folders.json");
  fs.writeFileSync(legacy, "{broken");
  const warn = t.mock.method(console, "warn", () => {});
  const workspace = createSitesWorkspace({}, { homeDir: dir, cwd: dir, env: {}, platform: "linux", sourceRoots: [] });
  createSiteFolders({ statePath, workspace }, { quarantine: () => false });
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(workspace.registry({}).hasMigration({ migration: "desktop-roots-config-v1" }), false);
  assert.equal(fs.readFileSync(legacy, "utf8"), "{broken");
});
