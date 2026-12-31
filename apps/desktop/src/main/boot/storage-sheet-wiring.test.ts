/**
 * @file Behaviour tests for `storage-sheet-wiring.ts`: the desktop Storage sheet's main-process
 * ports. The sender check, the confirm dialog copy, the item IDs, the sign-in removal binding and the
 * profile paths are the real modules; the partition removal, the sources binding, the CLI plan and
 * the spawn are captured so each port's target can be checked.
 */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mock, test } from "node:test";
import * as partitions from "@jini-ai/desktop-host/electron/partitions";
import { createChildEntries } from "@jini-ai/sidecar/supervisor";
import * as tovuServer from "../../tovu-server.ts";
import { readProjectsFile, sitesFilePath } from "../../tracked-sites.ts";
import { storageConfirmDialog } from "./storage-sheet-binding.ts";
import { type OpenSite, type OpenSites } from "./open-site-types.ts";
import type { StorageSheetWiring } from "./storage-sheet-wiring.ts";

type Ports = Record<string, unknown>;
const fn = (ports: Ports, name: string) => {
  const found = ports[name];
  assert.equal(typeof found, "function", `${name} is a bound port`);
  return found as (...input: unknown[]) => unknown;
};
const calls: { what: string; input: unknown; options?: unknown }[] = [];
const last = (what: string) => calls.filter((call) => call.what === what).at(-1) ?? assert.fail(`no ${what}`);
let sources: Ports | undefined;
let dialogResponse = 0;
const ipcMain = { handle: () => {} };
const electron = {
  app: { getPath: (name: string) => `/profile/${name}`, getAppPath: () => "/Applications/Tovu.app/Contents/Resources/app.asar" },
  dialog: { showMessageBox: async (options: unknown) => { calls.push({ what: "showMessageBox", input: options }); return { response: dialogResponse }; } },
  ipcMain,
  shell: { trashItem: async (target: string) => { calls.push({ what: "trashItem", input: target }); } },
  // `profile-storage.ts` (the partition token's home) names it at module scope; nothing here calls it.
  session: {},
};

mock.module("electron", { namedExports: electron });
mock.module("@jini-ai/desktop-host/electron/partitions", { namedExports: {
  ...partitions, removeAmbiguousPartition: async (input: unknown) => { calls.push({ what: "removeAmbiguousPartition", input }); return { state: "removed" }; },
} });
mock.module(new URL("./storage-sheet-sources.ts", import.meta.url).href, { namedExports: {
  bindStorageSheetSources: (required: Ports) => { sources = required; return { listStrict: async () => [] }; },
} });
mock.module(new URL("../../tovu-server.ts", import.meta.url).href, { namedExports: {
  ...tovuServer, buildCliSpawnPlan: (input: unknown) => { calls.push({ what: "plan", input }); return { command: "node", args: ["cli.js"] }; },
} });
mock.module("node:child_process", { defaultExport: childProcess, namedExports: {
  ...childProcess, spawn: (command: string, args: string[], options: { env: unknown; stdio: unknown }) => {
    calls.push({ what: "spawn", input: [command, args], options: options.stdio });
    return { spawned: true };
  },
} });

const { desktopStorageSheetDeps } = await import("./storage-sheet-wiring.ts");

const shellUrl = "file:///app/renderer/index.html";
const openSites: OpenSites = createChildEntries<OpenSite>({ onUnexpectedExit: () => {} });
const transitions = new Map<string, string>([["/sites/starting", "starting"]]);
const records: unknown[] = [];
const ledger = { ledger: true };
let cliMode = "source";
const desktopPartitions = { isManaged: () => true, readClaims: () => [], acquireSite: () => undefined };
const wiring: StorageSheetWiring = {
  runningLease: ({ dir }) => dir === "/sites/busy" ? { purpose: "maintenance" } : null,
  shellUrl, payloadRoot: "/payload", cliMode: () => cliMode as never,
  desktopReporter: { record: (input: unknown) => { records.push(input); return undefined; } } as never,
  storage: { desktopPartitions: desktopPartitions as never, desktopRetirement: { ledger } as never, cacheMeasure: (() => 0) as never },
  openSites,
  siteTransitions: { get: ({ key }: { key: string }) => transitions.get(key) } as never,
  serializer: { run: ({ key, fn: work }: { key: string; fn: () => unknown }) => { calls.push({ what: "fence", input: key }); return work(); } } as never,
};
const deps = desktopStorageSheetDeps(wiring) as unknown as Ports;
const bound = () => sources ?? assert.fail("the storage sources were not bound");

test("the sheet registers on Electron's ipcMain, has no tidy actions yet, and keeps the sources' own ports", async () => {
  assert.equal(deps.ipcMain, ipcMain);
  assert.deepEqual(await fn(deps, "tidyActions")(), []);
  assert.ok(fn(deps, "now")() instanceof Date);
  assert.equal(typeof deps.listStrict, "function");
});

test("only the sites home page's own main frame may use the sheet", () => {
  const sender = (url: string, type = "window") => ({ getURL: () => url, getType: () => type, isDestroyed: () => false });
  assert.equal(fn(deps, "allowedSender")({ sender: sender(shellUrl) }), true);
  assert.equal(fn(deps, "allowedSender")({ sender: sender(shellUrl, "webview") }), false);
  assert.equal(fn(deps, "allowedSender")({ sender: sender("http://127.0.0.1:4100/") }), false);
});

test("removing a sign-in goes through the profile's interlock and ledger, confirmed by the owner dialog", async () => {
  assert.deepEqual(await fn(deps, "removePartition")({ partition: "persist:site-a" }), { state: "removed" });
  const input = last("removeAmbiguousPartition").input as Ports & { root: { isManaged: unknown }; newToken: () => string };
  assert.equal(input.partition, "persist:site-a");
  assert.equal(input.interlock, desktopPartitions);
  assert.equal(input.ledger, ledger);
  assert.equal(input.root.isManaged, desktopPartitions.isManaged);
  assert.match(input.newToken(), /^[0-9a-f]{32}$/);
  assert.deepEqual(input.confirmation, { partition: "persist:site-a", confirmed: true, evidence: "owner-dialog" });
});

test("the owner confirms with the dialog's action button; its default, Cancel, confirms nothing", async () => {
  const request = { action: "trash-folder", label: "Bakery" };
  dialogResponse = 1;
  assert.equal(await fn(deps, "confirmDialog")(request), true);
  assert.deepEqual(last("showMessageBox").input, storageConfirmDialog(request as never));
  dialogResponse = 0;
  assert.equal(await fn(deps, "confirmDialog")(request), false);
});

test("item IDs are random hex held in main, and failures are reported per storage step", () => {
  const ids = deps.itemIds as { issue: (input: Ports) => string; resolve: (input: Ports) => unknown };
  const id = ids.issue({ senderId: 1, kind: "folder", target: { dir: "/sites/bakery" } });
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.deepEqual(ids.resolve({ senderId: 1, id, kind: "folder" }), { dir: "/sites/bakery" });
  const error = new Error("measure failed");
  fn(deps, "reportError")({ where: "list", error });
  assert.deepEqual(records.at(-1), { error, operation: "desktop.storage.list", step: "Use the Storage sheet" });
});

test("the sources read this profile's tracked list, ledger, sizes and partitions", () => {
  assert.equal(bound().projectsPath, sitesFilePath({ userDataDir: "/profile/userData" }));
  assert.equal(bound().readProjects, readProjectsFile);
  assert.equal(bound().ledger, ledger);
  assert.equal(bound().measure, wiring.storage.cacheMeasure);
  const parts = bound().partitions as Ports;
  assert.equal(parts.sessionDataDir, "/profile/sessionData");
  assert.equal(parts.isManaged, desktopPartitions.isManaged);
  assert.equal(parts.readClaims, desktopPartitions.readClaims);
});

test("a storage report runs the payload CLI in the current mode, with stdout only", () => {
  const cli = bound().cli as Ports;
  cliMode = "packaged";
  assert.deepEqual(fn(cli, "planFor")({ cliArgs: ["storage", "report"] }), { command: "node", args: ["cli.js"] });
  assert.deepEqual(last("plan").input, { repoRoot: "/payload", cliMode: "packaged", cliArgs: ["storage", "report"] });
  assert.deepEqual(fn(cli, "spawn")({ command: "node", args: ["cli.js", "storage"] }), { spawned: true });
  assert.deepEqual(last("spawn"), { what: "spawn", input: ["node", ["cli.js", "storage"]], options: ["ignore", "pipe", "ignore"] });
  cliMode = "source";
});

test("Trash never touches the payload, the app or the profile, and runs inside the folder's add/open fence", async () => {
  const trash = bound().trash as Ports & { fs: Ports };
  assert.deepEqual(trash.protectedRoots, ["/payload", "/Applications/Tovu.app/Contents/Resources/app.asar", "/profile/userData", "/profile/sessionData"]);
  const here = new URL(import.meta.url).pathname;
  assert.equal(((await fn(trash.fs, "lstat")(here)) as { isFile(): boolean }).isFile(), true);
  assert.equal(await fn(trash.fs, "realpath")(here), here);
  assert.equal(await fn(trash, "withAddOpenFence")({ dir: "/sites/bakery", run: async () => "ran" }), "ran");
  assert.equal(last("fence").input, "/sites/bakery");
  await fn(trash, "trashItem")("/sites/old");
  assert.equal(last("trashItem").input, "/sites/old");
});

test("a folder is live while this process has it open, else its transition, else idle", () => {
  const trash = bound().trash as Ports;
  openSites.set("/sites/bakery", { siteDir: "/sites/bakery", server: { onExit: () => {} } as never });
  assert.equal(fn(trash, "siteActivity")({ dir: "/sites/bakery" }), "live");
  assert.equal(fn(trash, "siteActivity")({ dir: "/sites/starting" }), "starting");
  assert.equal(fn(trash, "siteActivity")({ dir: "/sites/idle" }), "idle");
  assert.deepEqual(fn(trash, "runningLease")({ dir: "/sites/busy" }), { purpose: "maintenance" });
});
