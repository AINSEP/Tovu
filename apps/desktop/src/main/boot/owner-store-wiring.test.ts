/**
 * @file Behaviour tests for `owner-store-wiring.ts`: the shared-keys controller's CLI, dialog and
 * start-up settle bindings. Electron and the payload CLI are faked; the confirmation copy, the settle
 * decision and the legacy-file removal are the real modules.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import * as ownerStoreIpc from "../../owner-store-ipc.ts";
import type { LegacyImportReport, SharedOAuthDisconnectReport } from "../../contracts/owner-store.ts";

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "owner-store-wiring-"));
process.on("exit", () => fs.rmSync(userData, { recursive: true, force: true }));

type Dialog = { options: Record<string, unknown>; parent?: unknown };
const shown: Dialog[] = [];
const opened: Record<string, unknown>[] = [];
const cliCalls: { input: Record<string, unknown>; options: Record<string, unknown> }[] = [];
const state = {
  focused: undefined as object | undefined, all: [] as object[], response: 0,
  pick: { canceled: false, filePaths: ["/backups/keys.tovu-owner-backup"] } as { canceled: boolean; filePaths: string[] },
  legacy: "empty" as string,
};
let captured: Parameters<typeof ownerStoreIpc.createOwnerStoreController>[0] | undefined;

mock.module("electron", { namedExports: {
  app: { getPath: (name: string) => (name === "userData" ? userData : assert.fail(`unexpected path ${name}`)) },
  BrowserWindow: { getFocusedWindow: () => state.focused ?? null, getAllWindows: () => state.all },
  dialog: {
    showMessageBox: async (first: unknown, second?: Record<string, unknown>) => {
      shown.push(second ? { parent: first, options: second } : { options: first as Record<string, unknown> });
      return { response: state.response };
    },
    showOpenDialog: async (options: Record<string, unknown>) => { opened.push(options); return state.pick; },
  },
} });
mock.module(new URL("../../owner-store-cli.ts", import.meta.url).href, { namedExports: {
  runOwnerStoreCli: async (input: Record<string, unknown>, options: Record<string, unknown>) => {
    cliCalls.push({ input, options });
    return { ok: true, data: { legacy: state.legacy } };
  },
} });
mock.module(new URL("../../owner-store-ipc.ts", import.meta.url).href, { namedExports: {
  ...ownerStoreIpc,
  createOwnerStoreController: (ports: NonNullable<typeof captured>) => { captured = ports; return { execute: async () => ({ ok: true }) }; },
} });

const { createDesktopOwnerStore } = await import("./owner-store-wiring.ts");

const notices: unknown[] = [];
let cliMode = "source";
const reporter = { record: () => undefined } as unknown as Parameters<typeof createDesktopOwnerStore>[0]["reporter"];
const { ownerStore, settleLegacyOwnerStoreOnStart } = createDesktopOwnerStore({
  repoRoot: "/payload", cliMode: () => cliMode as never, reporter, showNotice: (notice) => notices.push(notice),
});
const ports = () => captured ?? assert.fail("the controller was not created");

test("the controller is the one the wiring returns, and it reports through the launch's reporter", () => {
  assert.equal(typeof ownerStore.execute, "function");
  assert.equal(ports().reporter, reporter);
});

test("every CLI call runs against this profile's userData and the payload, in the cli mode current at call time", async () => {
  await ports().run({ action: "status", fields: {} } as never);
  cliMode = "packaged";
  await ports().run({ action: "list", fields: {} } as never);
  assert.deepEqual(cliCalls.slice(-2), [
    { input: { action: "status", fields: {}, repoRoot: "/payload", userDataDir: userData }, options: { cliMode: "source" } },
    { input: { action: "list", fields: {}, repoRoot: "/payload", userDataDir: userData }, options: { cliMode: "packaged" } },
  ]);
  cliMode = "source";
});

const importReport: LegacyImportReport = { applied: false, items: [{ label: "Stripe", provider: "stripe", status: "new" } as never], pending: [] };
const disconnectReport: SharedOAuthDisconnectReport = { id: "g1", label: "Google", sites: ["Bakery"], revision: 1, applied: false, status: "ok", remoteRevocation: "not-needed" };

test("the import question is parented to the focused window, and only its first button imports", async () => {
  const focused = { id: "focused" };
  state.focused = focused; state.all = [{ id: "other" }];
  state.response = 0;
  assert.equal(await ports().confirmImport({ report: importReport }), true);
  state.response = 1;
  assert.equal(await ports().confirmImport({ report: importReport }), false);
  const [first] = shown.slice(-2);
  assert.equal(first?.parent, focused);
  assert.deepEqual(first?.options, { type: "question", buttons: ["Import", "Cancel"], defaultId: 0, cancelId: 1, ...ownerStoreIpc.importConfirmation({ report: importReport }) });
});

test("with no focused window the question falls back to the first app window, and with none it is unparented", async () => {
  const fallback = { id: "first" };
  state.focused = undefined; state.all = [fallback, { id: "second" }]; state.response = 0;
  await ports().confirmImport({ report: importReport });
  assert.equal(shown.at(-1)?.parent, fallback);
  state.all = [];
  await ports().confirmImport({ report: importReport });
  assert.equal(shown.at(-1)?.parent, undefined);
  assert.equal(shown.at(-1)?.options.type, "question");
});

test("the disconnect warning defaults to Cancel and disconnects only on its first button", async () => {
  state.focused = undefined; state.all = [];
  state.response = 0;
  assert.equal(await ports().confirmDisconnect?.({ report: disconnectReport }), true);
  state.response = 1;
  assert.equal(await ports().confirmDisconnect?.({ report: disconnectReport }), false);
  assert.deepEqual(shown.at(-1)?.options, { type: "warning", buttons: ["Disconnect everywhere", "Cancel"], defaultId: 1, cancelId: 1,
    ...ownerStoreIpc.disconnectConfirmation({ report: disconnectReport }) });
});

test("the backup picker is the native open dialog for one backup file; a cancel or an empty pick is null", async () => {
  state.pick = { canceled: false, filePaths: ["/backups/keys.tovu-owner-backup"] };
  assert.equal(await ports().pickBackup(), "/backups/keys.tovu-owner-backup");
  assert.deepEqual(opened.at(-1), { title: "Import shared keys", filters: [{ name: "Tovu shared keys backup", extensions: ["tovu-owner-backup"] }], properties: ["openFile"] });
  state.pick = { canceled: true, filePaths: ["/ignored"] };
  assert.equal(await ports().pickBackup(), null);
  state.pick = { canceled: false, filePaths: [] };
  assert.equal(await ports().pickBackup(), null);
});

/** Wait for the fire-and-forget settle to finish its one CLI call and what follows it. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

test("start-up settle deletes an empty legacy store's four files from this profile's userData", async () => {
  const files = ["owner.db", "owner.db-wal", "owner.db-shm", "owner.key"];
  for (const file of files) fs.writeFileSync(path.join(userData, file), "x");
  fs.writeFileSync(path.join(userData, "keep.json"), "{}");
  state.legacy = "empty";
  settleLegacyOwnerStoreOnStart();
  await settled();
  assert.deepEqual(fs.readdirSync(userData).sort(), ["keep.json"]);
  assert.deepEqual(cliCalls.at(-1)?.input, { action: "status", fields: {}, repoRoot: "/payload", userDataDir: userData });
});

test("start-up settle keeps a legacy store that holds keys and shows the import notice", async () => {
  fs.writeFileSync(path.join(userData, "owner.db"), "x");
  state.legacy = "available";
  const before = notices.length;
  settleLegacyOwnerStoreOnStart();
  await settled();
  assert.equal(fs.existsSync(path.join(userData, "owner.db")), true);
  assert.equal(notices.length, before + 1);
  assert.deepEqual(notices.at(-1), { type: "info", message: "Shared keys from an older version can be imported",
    detail: "Open Shared keys and choose Import from this computer. You see what imports before anything changes." });
});
