/**
 * @file The "Add Tovu Website" button, proven end to end on this side of the wire: from the channel
 * string the PRELOAD actually sends, through the real registered IPC handler, to a real pointer row
 * in a real registry file on disk.
 *
 * The emitted preload chooses the channel. The Electron mock dispatches that call to the handler
 * registered for it, so a mismatch fails before the folder or registry can be touched.
 */
import test, { after, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { registerSiteIpcHandlers } from "./project-ipc.ts";
import type { ProjectIpcDeps } from "./project-ipc.types.ts";
import { addSitePointer } from "./add-site-pointer.ts";
import { SITE_ORIGIN, sitesFilePath, readTrackedSites } from "./tracked-sites.ts";
import { classifySiteDirSafely } from "./site-dir-store.ts";
import { readRegistry, isLiveServeRow, registryDirPath } from "./site-child-registry.ts";
import { SITE_IPC_CHANNELS } from "./contracts/project.ts";
import { loadEmittedPreload } from "./preload/emitted-preload.test-support.ts";
import { createTempDirAllocator } from "../../../development/test-support/temp-dir.ts";

const makeTempDir = createTempDirAllocator({ registerCleanup: after });

function tempDir() {
  return makeTempDir({ prefix: "tovu-desktop-add-button-" });
}

function siteFixture(name = "existing-site") {
  const dir = path.join(tempDir(), name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ name }));
  fs.writeFileSync(path.join(dir, ".site-meta.json"), JSON.stringify({ siteId: `id-${name}` }));
  return dir;
}

/** Connect the emitted bridge to real registration and disk effects through fake Electron ports. */
async function wireAddSite({ t, pickedPath }: { t: TestContext; pickedPath: string | null }) {
  const handlers = new Map<string, Parameters<ProjectIpcDeps["ipcMain"]["handle"]>[1]>();
  const shown: Array<Parameters<ProjectIpcDeps["dialog"]["showOpenDialog"]>[0]> = [];
  const userDataDir = tempDir();
  const projectsPath = sitesFilePath({ userDataDir });

  registerSiteIpcHandlers({
    ipcMain: { handle: (channel: string, handler: Parameters<ProjectIpcDeps["ipcMain"]["handle"]>[1]) => handlers.set(channel, handler) },
    dialog: {
      showOpenDialog: async (options: Parameters<ProjectIpcDeps["dialog"]["showOpenDialog"]>[0]) => {
        shown.push(options);
        return pickedPath === null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [pickedPath] };
      },
    },
    shell: { openExternal: async () => {} },
    openSites: new Map(),
    serializer: { run: ({ fn }: { key: string; fn: () => unknown }) => fn() },
    projectsPath,
    beforeAddedRows: () => {},
    registryPath: registryDirPath({ userDataDir }),
    repoRoot: "/repo",
    statePath: path.join(userDataDir, "desktop-state.json"),
    cliMode: "source",
    readSiteName: ({ siteDir }: { siteDir: string }) => path.basename(siteDir),
    readPreviewVersion: () => null,
    adoptSiteDir: async () => assert.fail("adoptSiteDir must not be reached — it inits empty folders"),
    classifySiteDir: classifySiteDirSafely,
    addSitePointer,
    openSiteServer: async () => {},
    recordSiteClosed: () => {},
    readRegistry,
    isLiveServeRow,
    siteScanRoots: [],
    recentSiteDirs: () => [],
    ctx: {},
    // `writeSiteName`/`readPreviewDataUrl`/`deletePreview` are absent — this suite never renames,
    // fetches, or drops a preview, and the pre-migration JS never had to supply them either.
  } as unknown as ProjectIpcDeps);

  const preload = await loadEmittedPreload({ t, invoke: async (channel, ...args) => {
    const handler = handlers.get(channel);
    assert.ok(handler, `no handler is registered on '${channel}'`);
    return handler({}, ...args);
  } });
  return { ...preload, handlers, shown, projectsPath };
}

test("the preload, the contract and the handler all agree on the button's channel", async (t) => {
  const { runner, calls, handlers } = await wireAddSite({ t, pickedPath: siteFixture() });

  await runner.addSite();
  assert.deepEqual(calls, [[SITE_IPC_CHANNELS.addSite]]);
  const channel = calls[0]?.[0];
  assert.strictEqual(channel, "runner:sites:add-site");
  assert.ok(handlers.has(channel));
});

test("CLICKING the button adds a pointer for an existing site folder", async (t) => {
  const siteDir = siteFixture("my-real-website");
  const { runner, projectsPath } = await wireAddSite({ t, pickedPath: siteDir });
  const before = fs.readdirSync(siteDir).sort();
  const beforeBytes = before.map((name) => fs.readFileSync(path.join(siteDir, name)));

  // 1. The renderer gets a usable record back, so the card can render without a second round trip.
  const record = await runner.addSite();
  assert.ok(record);
  assert.equal(record.id, siteDir);
  assert.equal(record.installDir, siteDir);
  assert.equal(record.displayName, "my-real-website");
  // 2. A POINTER is on disk — read back through the same reader the Projects screen uses.
  const rows = readTrackedSites({ projectsPath });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.siteDir, siteDir); // just asserted rows.length === 1 above, so index 0 exists
  // 3. `adopted`, so a later delete can never erase someone else's website.
  assert.equal(rows[0]!.origin, SITE_ORIGIN.adopted); // just asserted rows.length === 1 above, so index 0 exists
  assert.equal(record.deleteErasesFiles, false);
  // 4. Pointer semantics, proven rather than promised: the folder is byte-for-byte as it was found.
  assert.deepEqual(fs.readdirSync(siteDir).sort(), before);
  assert.deepEqual(before.map((name) => fs.readFileSync(path.join(siteDir, name))), beforeBytes);
});

test("CLICKING the button REFUSES an empty folder and creates nothing in it", async (t) => {
  const empty = path.join(tempDir(), "fresh");
  fs.mkdirSync(empty);
  const { runner, projectsPath } = await wireAddSite({ t, pickedPath: empty });

  await assert.rejects(() => runner.addSite(), /no Tovu site here to add/);

  // The refusal names the fix, which is what the renderer surfaces verbatim.
  await assert.rejects(() => runner.addSite(), /Create website/);
  // No site was initialized — the exact difference from "Create website", which WOULD init here.
  assert.deepEqual(fs.readdirSync(empty), []);
  assert.deepEqual(readTrackedSites({ projectsPath }), []);
});

test("CLICKING the button REFUSES a folder of unrelated files and an incomplete site", async (t) => {
  const occupied = path.join(tempDir(), "documents");
  fs.mkdirSync(occupied);
  fs.writeFileSync(path.join(occupied, "taxes.pdf"), "x");
  const incomplete = path.join(tempDir(), "half");
  fs.mkdirSync(incomplete);
  fs.writeFileSync(path.join(incomplete, "config.json"), "{}");

  await t.test("unrelated files", async (t) => {
    const { runner, projectsPath } = await wireAddSite({ t, pickedPath: occupied });
    await assert.rejects(() => runner.addSite(), /folder of unrelated files/);
    assert.deepEqual(readTrackedSites({ projectsPath }), []);
    assert.deepEqual(fs.readdirSync(occupied), ["taxes.pdf"]);
  });
  await t.test("incomplete site", async (t) => {
    const { runner, projectsPath } = await wireAddSite({ t, pickedPath: incomplete });
    await assert.rejects(() => runner.addSite(), /half-initialized or damaged/);
    assert.deepEqual(readTrackedSites({ projectsPath }), []);
    assert.deepEqual(fs.readdirSync(incomplete), ["config.json"]);
  });
});

test("the button's dialog cannot create the folder it is about to refuse", async (t) => {
  const { runner, shown } = await wireAddSite({ t, pickedPath: siteFixture() });

  await runner.addSite();

  // `handleCreate` passes `createDirectory` deliberately; this must not. A folder made in the
  // dialog is empty by definition, and empty is exactly what this verb refuses.
  assert.deepEqual(shown[0]!.properties, ["openDirectory"]); // this test's own call above pushed exactly one entry
});

test("a cancelled dialog returns null and writes nothing", async (t) => {
  const { runner, projectsPath } = await wireAddSite({ t, pickedPath: null });

  assert.equal(await runner.addSite(), null);

  assert.deepEqual(readTrackedSites({ projectsPath }), []);
});
