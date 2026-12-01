/** T01 round 2: real SQLite settings carry-over, isolation and recovery (ADR-066). */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { openNativeSqlite, type NativeSqliteDatabase } from "../../website/src/platform/db/kernel/drivers/sqlite.ts";
import { openDesktopAppDatabase } from "./desktop-app-database.ts";
import { DESKTOP_APP_MIGRATIONS, DESKTOP_APP_LEDGER } from "./app-migrations/index.ts";
import { createDesktopAppDatabaseBinding } from "./main/boot/app-database-binding.ts";
import { createDesktopUpdater } from "./main/updates/desktop-updater.ts";
import { desktopSettingsMenu } from "./main/updates/settings-menu.ts";
import { productTelemetrySettingsHandle } from "./desktop-product-telemetry-settings.ts";

const APP_OPEN_ERROR = "Cannot open desktop settings in app.db. Check the app data folder permissions, then restart Tovu.";
const SITE_VIEW_SAVE_ERROR = "Cannot save Loaded sites or idle sleep in app.db. No choice was changed. Check the app data folder permissions and try again.";

function settingsFailure({ error, message, cause, name = "Error" }: {
  error: unknown; message: string; cause: string; name?: string;
}, _optional = {}): boolean {
  assert.ok(error instanceof Error);
  assert.equal(error.name, name);
  assert.equal(error.message, message);
  assert.ok(error.cause instanceof Error);
  assert.equal(error.cause.message, cause);
  return true;
}

function fixture({ t, legacy }: { t: TestContext; legacy?: string }, _optional = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-app-db-"));
  const legacyPath = path.join(userDataDir, "desktop-preferences.json");
  if (legacy !== undefined) fs.writeFileSync(legacyPath, legacy);
  const clients: NativeSqliteDatabase[] = [];
  const open: typeof openNativeSqlite = (file, options) => {
    const client = openNativeSqlite(file, options);
    clients.push(client);
    return client;
  };
  t.after(() => {
    for (const client of clients) if (client.open) client.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });
  return { userDataDir, locale: "en", legacyPath, clients, open };
}

test("T01: app.db imports the update choice without touching desktop or site chats or sibling settings", async t => {
  const legacy = JSON.stringify({ automaticUpdates: false, maximumLiveSiteViews: 3, productTelemetry: { usage: false }, future: "keep" });
  const f = fixture({ t, legacy });
  const desktopChats = path.join(f.userDataDir, "desktop-chat-conversations.json");
  const siteDir = path.join(f.userDataDir, "site");
  fs.mkdirSync(siteDir);
  const siteChats = path.join(siteDir, "chat.db");
  fs.writeFileSync(desktopChats, '{"conversations":[{"id":"keep"}]}');
  fs.writeFileSync(siteChats, "existing site chat fixture");
  const store = await openDesktopAppDatabase(f);
  assert.equal(store.readAutomaticUpdates({}), false);
  assert.equal(fs.readFileSync(f.legacyPath, "utf8"), legacy);
  assert.equal(fs.readFileSync(desktopChats, "utf8"), '{"conversations":[{"id":"keep"}]}');
  assert.equal(fs.readFileSync(siteChats, "utf8"), "existing site chat fixture");
  assert.equal(fs.existsSync(path.join(f.userDataDir, "chats.db")), false);
  assert.equal(f.clients[0]!.name, path.join(f.userDataDir, "app.db"));
  const tables = f.clients[0]!.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  assert.deepEqual(tables.map(row => (row as { name: string }).name).sort(), [DESKTOP_APP_LEDGER, "tovu_desktop_settings", "tovu_desktop_site_view_settings", "tovu_desktop_product_consent", "tovu_desktop_window_bounds"].sort());
  await store.close({});
  assert.equal(f.clients[0]!.open, false);
});

test("T01: imported SQLite settings stay authoritative across restart and a broken legacy file", async t => {
  const f = fixture({ t, legacy: '{"automaticUpdates":false}' });
  const first = await openDesktopAppDatabase(f);
  first.writeAutomaticUpdates({ enabled: true });
  await first.close({});
  fs.writeFileSync(f.legacyPath, "{damaged after successful import");
  const second = await openDesktopAppDatabase(f);
  assert.equal(second.readAutomaticUpdates({}), true, "stale JSON cannot resurrect the previous choice");
  second.writeAutomaticUpdates({ enabled: false });
  await second.close({});
  const third = await openDesktopAppDatabase(f);
  assert.equal(third.readAutomaticUpdates({}), false);
  const ledger = f.clients[2]!.prepare(`SELECT id, checksum FROM ${DESKTOP_APP_LEDGER}`).all();
  assert.deepEqual(ledger, DESKTOP_APP_MIGRATIONS.map(({ id, checksum }) => ({ id, checksum })));
});

test("T01: missing legacy settings default on once; profiles and open instances remain independent", async t => {
  const f = fixture({ t });
  const other = fixture({ t, legacy: '{"automaticUpdates":false}' });
  const first = await openDesktopAppDatabase(f);
  const second = await openDesktopAppDatabase(f);
  const isolated = await openDesktopAppDatabase(other);
  assert.equal(first.readAutomaticUpdates({}), true);
  assert.equal(isolated.readAutomaticUpdates({}), false);
  first.writeAutomaticUpdates({ enabled: false });
  assert.equal(second.readAutomaticUpdates({}), false, "reads do not cache another process's stale choice");
  second.writeAutomaticUpdates({ enabled: true });
  assert.equal(first.readAutomaticUpdates({}), true);
  assert.equal(isolated.readAutomaticUpdates({}), false);
  await first.close({});
  await second.close({});
  fs.writeFileSync(f.legacyPath, '{"automaticUpdates":false}');
  const restarted = await openDesktopAppDatabase(f);
  assert.equal(restarted.readAutomaticUpdates({}), true, "a file appearing later is not imported");
});

test("T01: invalid old update field values preserve the existing on-by-default policy", async t => {
  for (const value of ["false", null, 0, [], {}]) {
    const f = fixture({ t, legacy: JSON.stringify({ automaticUpdates: value }) });
    const store = await openDesktopAppDatabase(f);
    assert.equal(store.readAutomaticUpdates({}), true, JSON.stringify(value));
  }
});

test("T01: malformed legacy input refuses import, closes SQLite and can be repaired without resetting history", async t => {
  for (const legacy of ["{broken", "null", "[]", '"off"']) {
    const f = fixture({ t, legacy });
    await assert.rejects(openDesktopAppDatabase(f), /desktop-preferences\.json/);
    assert.equal(f.clients[0]!.open, false);
    assert.equal(fs.readFileSync(f.legacyPath, "utf8"), legacy);
    fs.writeFileSync(f.legacyPath, '{"automaticUpdates":false}');
    const repaired = await openDesktopAppDatabase(f);
    assert.equal(repaired.readAutomaticUpdates({}), false);
  }
});

test("T01: an unreadable legacy file fails closed and preserves its bytes for a later retry", async t => {
  const f = fixture({ t, legacy: '{"automaticUpdates":false}' });
  await assert.rejects(openDesktopAppDatabase(f, { readLegacy: () => ({ state: "unreadable" }) }), /desktop-preferences\.json/);
  assert.equal(f.clients[0]!.open, false);
  assert.equal(fs.readFileSync(f.legacyPath, "utf8"), '{"automaticUpdates":false}');
  const repaired = await openDesktopAppDatabase(f);
  assert.equal(repaired.readAutomaticUpdates({}), false);
});

test("T01: interrupted carry-over rolls back its completion row so the next boot retries", async t => {
  const f = fixture({ t, legacy: '{"automaticUpdates":false}' });
  await assert.rejects(openDesktopAppDatabase(f, { readLegacy: () => {
    f.clients[0]!.exec("CREATE TEMP TRIGGER interrupt_import BEFORE INSERT ON tovu_desktop_settings BEGIN SELECT RAISE(ABORT, 'injected interruption'); END");
    return { state: "ok", value: { automaticUpdates: false } };
  } }), /app\.db/);
  assert.equal(f.clients[0]!.open, false);
  const restarted = await openDesktopAppDatabase(f);
  assert.equal(restarted.readAutomaticUpdates({}), false);
  assert.equal(fs.readFileSync(f.legacyPath, "utf8"), '{"automaticUpdates":false}');
});

test("T01: a rejected SQLite save preserves the last value and does not expose driver details", async t => {
  const f = fixture({ t });
  const store = await openDesktopAppDatabase(f);
  f.clients[0]!.exec("CREATE TEMP TRIGGER reject_update BEFORE UPDATE ON tovu_desktop_settings BEGIN SELECT RAISE(ABORT, 'private driver detail'); END");
  assert.throws(() => store.writeAutomaticUpdates({ enabled: false }), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /app\.db/);
    assert.ok(!error.message.includes("private driver detail"));
    return true;
  });
  assert.equal(store.readAutomaticUpdates({}), true);
  f.clients[0]!.exec("DROP TRIGGER reject_update");
  store.writeAutomaticUpdates({ enabled: false });
  assert.equal(store.readAutomaticUpdates({}), false);
  await store.close({});
  await store.close({});
  assert.throws(() => store.readAutomaticUpdates({}));
  assert.throws(() => store.writeAutomaticUpdates({ enabled: true }));
});

test("T01: unsupported app database history refuses boot and releases the connection", async t => {
  const f = fixture({ t });
  const store = await openDesktopAppDatabase(f);
  f.clients[0]!.prepare(`INSERT INTO ${DESKTOP_APP_LEDGER} (id, checksum, applied_at) VALUES (?, ?, ?)`).run("9999_newer_app", "a".repeat(64), "2026-11-29");
  await store.close({});
  await assert.rejects(openDesktopAppDatabase(f), /app\.db/);
  assert.equal(f.clients[1]!.open, false);
});

test("T01: the app database TS migration is pinned to its immutable source", () => {
  for (const step of DESKTOP_APP_MIGRATIONS) {
    const source = fs.readFileSync(new URL(`./app-migrations/${step.id}.ts`, import.meta.url), "utf8");
    assert.equal(step.checksum, createHash("sha256").update(source).digest("hex"));
  }
});

test("T01: the native Settings checkbox and updater share app.db and restore the checkbox after a failed save", async t => {
  const f = fixture({ t, legacy: '{"automaticUpdates":false,"maximumLiveSiteViews":3}' });
  const settings = createDesktopAppDatabaseBinding({ userDataDir: () => f.userDataDir, locale: () => f.locale, openSqlite: f.open });
  await settings.initialize({});
  let loads = 0;
  const updater = createDesktopUpdater({ ports: {
    automaticUpdates: () => settings.readAutomaticUpdates({}), saveAutomaticUpdates: value => settings.writeAutomaticUpdates(value),
    skipReason: () => "test launch", quitIdle: () => true,
    loadNativeUpdater: async () => { loads++; throw new Error("No native updater in this test"); },
    controllerDeps: () => { throw new Error("No controller in this test"); },
    promptUpdateReady: async () => false, log: () => {}, logError: () => {},
  } });
  const errors: string[] = [];
  const menu = desktopSettingsMenu({
    locale: f.locale, preferencePath: f.legacyPath, product: { launch: undefined, consentChanged: () => {} },
    setAutomaticUpdates: updater.setAutomaticUpdates, showErrorBox: ({ content }) => errors.push(content),
  }, { readAutomatic: () => settings.readAutomaticUpdates({}) });
  const item = menu.submenu[0] as { checked: boolean; click(checkbox: { checked: boolean }): void };
  assert.equal(item.checked, false);
  await updater.start();
  assert.equal(loads, 0, "the imported disabled setting prevents startup");
  item.click({ checked: true });
  await updater.start();
  assert.equal(settings.readAutomaticUpdates({}), true);
  assert.equal(loads, 0, "the injected test-launch policy also prevents native work");
  f.clients[0]!.exec("CREATE TEMP TRIGGER reject_menu_save BEFORE UPDATE ON tovu_desktop_settings BEGIN SELECT RAISE(ABORT, 'private save detail'); END");
  const checkbox = { checked: false };
  item.click(checkbox);
  assert.equal(checkbox.checked, true);
  assert.equal(settings.readAutomaticUpdates({}), true);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /app\.db/);
  assert.ok(!errors[0]!.includes("private save detail"));
  assert.deepEqual(JSON.parse(fs.readFileSync(f.legacyPath, "utf8")), { automaticUpdates: false, maximumLiveSiteViews: 3 });
  updater.willQuit();
  await settings.close({});
});

test("T01: Loaded sites and idle sleep import once without rewriting the legacy snapshot", async t => {
  const legacy = JSON.stringify({ automaticUpdates: false, maximumLiveSiteViews: 3, idleSiteSleepMinutes: 0, productTelemetry: { usage: false } });
  const f = fixture({ t, legacy });
  const first = await openDesktopAppDatabase(f);
  assert.equal(first.readMaximumLiveSiteViews({}), 3);
  assert.equal(first.readIdleSiteSleepMinutes({}), 0);
  assert.equal(first.writeMaximumLiveSiteViews({ maximumLiveSiteViews: 9 }), 5);
  assert.equal(first.writeIdleSiteSleepMinutes({ idleSiteSleepMinutes: 30 }), 30);
  assert.equal(fs.readFileSync(f.legacyPath, "utf8"), legacy);
  first.close({});
  fs.writeFileSync(f.legacyPath, "{broken old snapshot");
  const second = await openDesktopAppDatabase(f, { readLegacy: () => { throw new Error("Completed imports must not read JSON"); } });
  assert.equal(second.readMaximumLiveSiteViews({}), 5);
  assert.equal(second.readIdleSiteSleepMinutes({}), 30);
  assert.equal(second.readAutomaticUpdates({}), false);
});

test("T01: site-view carry-over preserves legacy clamping, defaults and exact sleep choices", async t => {
  const choices = [
    { maximumLiveSiteViews: 8, idleSiteSleepMinutes: 5, maximum: 5, sleep: 5 },
    { maximumLiveSiteViews: 2, idleSiteSleepMinutes: 10, maximum: 2, sleep: 10 },
    { maximumLiveSiteViews: 0, idleSiteSleepMinutes: 15, maximum: 1, sleep: 10 },
    { maximumLiveSiteViews: 2.5, idleSiteSleepMinutes: "0", maximum: 1, sleep: 10 },
    { maximumLiveSiteViews: "4", idleSiteSleepMinutes: null, maximum: 1, sleep: 10 },
    { maximumLiveSiteViews: Number.MAX_SAFE_INTEGER + 1, maximum: 1, sleep: 10 },
    { maximum: 1, sleep: 10 },
  ];
  for (const choice of choices) {
    const f = fixture({ t, legacy: JSON.stringify(choice) });
    const store = await openDesktopAppDatabase(f);
    assert.equal(store.readMaximumLiveSiteViews({}), choice.maximum);
    assert.equal(store.readIdleSiteSleepMinutes({}), choice.sleep);
  }
});

test("T01: site-view choices see other connections while profiles and individual fields stay independent", async t => {
  const f = fixture({ t });
  const other = fixture({ t, legacy: '{"maximumLiveSiteViews":4,"idleSiteSleepMinutes":0}' });
  const first = await openDesktopAppDatabase(f);
  const second = await openDesktopAppDatabase(f);
  const isolated = await openDesktopAppDatabase(other);
  assert.equal(first.readMaximumLiveSiteViews({}), 1);
  assert.equal(first.readIdleSiteSleepMinutes({}), 10);
  first.writeMaximumLiveSiteViews({ maximumLiveSiteViews: 3 });
  assert.equal(second.readMaximumLiveSiteViews({}), 3);
  second.writeIdleSiteSleepMinutes({ idleSiteSleepMinutes: 5 });
  assert.equal(first.readIdleSiteSleepMinutes({}), 5);
  assert.equal(first.readMaximumLiveSiteViews({}), 3);
  assert.equal(first.readAutomaticUpdates({}), true);
  assert.equal(isolated.readMaximumLiveSiteViews({}), 4);
  assert.equal(isolated.readIdleSiteSleepMinutes({}), 0);
  first.close({}); second.close({});
  fs.writeFileSync(f.legacyPath, '{"maximumLiveSiteViews":2,"idleSiteSleepMinutes":0}');
  const restarted = await openDesktopAppDatabase(f);
  assert.equal(restarted.readMaximumLiveSiteViews({}), 3, "missing-file import has a durable completion marker");
  assert.equal(restarted.readIdleSiteSleepMinutes({}), 5);
});

/** Build precisely round 2's schema/history, so upgrade tests cannot hide behind a fresh install. */
async function roundTwoProfile({ f }: { f: ReturnType<typeof fixture> }, _optional = {}) {
  const { migrate } = await import("@jini-ai/db/migrate");
  const { sqliteKernel } = await import("@jini-ai/db/kernel/sqlite");
  const client = f.open(path.join(f.userDataDir, "app.db"), {});
  await migrate({ kernel: sqliteKernel<unknown>({ source: client }), steps: [DESKTOP_APP_MIGRATIONS[0]!],
    ledgerTable: DESKTOP_APP_LEDGER }, { appName: "Tovu" });
  client.prepare("INSERT INTO tovu_desktop_settings (id, automatic_updates) VALUES (1, 0)").run();
  client.close();
}

test("T01: upgrading round-2 app.db imports site choices without reviving the JSON update value", async t => {
  const f = fixture({ t, legacy: '{"automaticUpdates":true,"maximumLiveSiteViews":4,"idleSiteSleepMinutes":30}' });
  await roundTwoProfile({ f });
  const store = await openDesktopAppDatabase(f);
  assert.equal(store.readAutomaticUpdates({}), false);
  assert.equal(store.readMaximumLiveSiteViews({}), 4);
  assert.equal(store.readIdleSiteSleepMinutes({}), 30);
  assert.deepEqual(f.clients[1]!.prepare(`SELECT id FROM ${DESKTOP_APP_LEDGER}`).all(), DESKTOP_APP_MIGRATIONS.map(({ id }) => ({ id })));
});

test("T01: failed round-2 carry-over remains retryable and preserves the prior update choice", async t => {
  const f = fixture({ t, legacy: "{broken" });
  await roundTwoProfile({ f });
  await assert.rejects(openDesktopAppDatabase(f), /desktop-preferences\.json/);
  assert.equal(f.clients[1]!.open, false);
  assert.equal(fs.readFileSync(f.legacyPath, "utf8"), "{broken");
  await assert.rejects(openDesktopAppDatabase(f, { readLegacy: () => ({ state: "unreadable" }) }), /desktop-preferences\.json/);
  assert.equal(f.clients[2]!.open, false);
  fs.writeFileSync(f.legacyPath, '{"automaticUpdates":true,"maximumLiveSiteViews":2,"idleSiteSleepMinutes":0}');
  const repaired = await openDesktopAppDatabase(f);
  assert.equal(repaired.readAutomaticUpdates({}), false);
  assert.equal(repaired.readMaximumLiveSiteViews({}), 2);
  assert.equal(repaired.readIdleSiteSleepMinutes({}), 0);
});

test("T01: an interrupted site-view import rolls back both choices and retries the whole snapshot", async t => {
  const f = fixture({ t, legacy: '{"maximumLiveSiteViews":3,"idleSiteSleepMinutes":0}' });
  await roundTwoProfile({ f });
  await assert.rejects(openDesktopAppDatabase(f, { readLegacy: () => {
    f.clients[1]!.exec("CREATE TEMP TRIGGER interrupt_site_import BEFORE INSERT ON tovu_desktop_site_view_settings BEGIN SELECT RAISE(ABORT, 'private import detail'); END");
    return { state: "ok", value: { maximumLiveSiteViews: 3, idleSiteSleepMinutes: 0 } };
  } }), /app\.db/);
  assert.equal(f.clients[1]!.open, false);
  fs.writeFileSync(f.legacyPath, '{"maximumLiveSiteViews":4,"idleSiteSleepMinutes":30}');
  const repaired = await openDesktopAppDatabase(f);
  assert.equal(repaired.readMaximumLiveSiteViews({}), 4);
  assert.equal(repaired.readIdleSiteSleepMinutes({}), 30);
  assert.equal(repaired.readAutomaticUpdates({}), false);
});

test("T01: invalid site-view saves and SQLite failures retain both previous choices and redact details", async t => {
  const f = fixture({ t, legacy: '{"maximumLiveSiteViews":3,"idleSiteSleepMinutes":0}' });
  const store = await openDesktopAppDatabase(f);
  for (const value of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => store.writeMaximumLiveSiteViews({ maximumLiveSiteViews: value }));
  for (const value of [-1, 15, NaN]) assert.throws(() => store.writeIdleSiteSleepMinutes({ idleSiteSleepMinutes: value }));
  f.clients[0]!.exec("CREATE TEMP TRIGGER reject_site_save BEFORE UPDATE ON tovu_desktop_site_view_settings BEGIN SELECT RAISE(ABORT, 'private driver detail'); END");
  for (const save of [() => store.writeMaximumLiveSiteViews({ maximumLiveSiteViews: 2 }), () => store.writeIdleSiteSleepMinutes({ idleSiteSleepMinutes: 30 })]) {
    assert.throws(save, error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /app\.db/);
      assert.ok(!error.message.includes("private driver detail"));
      return true;
    });
  }
  assert.equal(store.readMaximumLiveSiteViews({}), 3);
  assert.equal(store.readIdleSiteSleepMinutes({}), 0);
  f.clients[0]!.exec("DROP TRIGGER reject_site_save");
  for (const idleSiteSleepMinutes of [0, 5, 10, 30]) assert.equal(store.writeIdleSiteSleepMinutes({ idleSiteSleepMinutes }), idleSiteSleepMinutes);
  for (const maximumLiveSiteViews of [1, 2, 3, 4, 5]) assert.equal(store.writeMaximumLiveSiteViews({ maximumLiveSiteViews }), maximumLiveSiteViews);
  store.close({});
  assert.throws(() => store.readMaximumLiveSiteViews({}));
  assert.throws(() => store.readIdleSiteSleepMinutes({}));
});

test("T01: Loaded sites menu and shell IPC share SQLite and restore the menu after a rejected save", async t => {
  const { registerSiteViewPreferenceIpc } = await import("./site-view-preference.ts");
  const { SITE_VIEW_PREFERENCE_CHANNELS } = await import("./contracts/site-view-preference.ts");
  const f = fixture({ t, legacy: '{"maximumLiveSiteViews":2,"idleSiteSleepMinutes":0}' });
  const settings = createDesktopAppDatabaseBinding({ userDataDir: () => f.userDataDir, locale: () => f.locale, openSqlite: f.open });
  await settings.initialize({});
  const handlers = new Map<string, (event: { sender: string }, value?: unknown) => number>();
  const off = registerSiteViewPreferenceIpc({ ipcMain: {
    handle: (channel, handler) => { handlers.set(channel, handler); }, removeHandler: channel => { handlers.delete(channel); },
  }, allowed: ({ sender }) => sender === "shell", read: () => settings.readMaximumLiveSiteViews({}), write: settings.writeMaximumLiveSiteViews });
  t.after(off);
  assert.equal(handlers.get(SITE_VIEW_PREFERENCE_CHANNELS.write)!({ sender: "shell" }, 3), 3);
  assert.equal(settings.readMaximumLiveSiteViews({}), 3);
  const errors: string[] = [];
  const menu = desktopSettingsMenu({ locale: f.locale, preferencePath: f.legacyPath,
    product: { launch: undefined, consentChanged() {} }, setAutomaticUpdates() {},
    setMaximumLiveSiteViews: settings.writeMaximumLiveSiteViews, showErrorBox: ({ content }) => errors.push(content),
  }, { readAutomatic: () => settings.readAutomaticUpdates({}), readViewMaximum: () => settings.readMaximumLiveSiteViews({}) });
  const choices = menu.submenu[1]!.submenu as { id: string; checked: boolean; click(item: { checked: boolean; menu?: { items: { id: string; checked: boolean }[] } }): void }[];
  assert.equal(choices[2]!.checked, true, "menu reads the newer shell save from app.db");
  choices[3]!.click({ checked: true });
  assert.equal(handlers.get(SITE_VIEW_PREFERENCE_CHANNELS.read)!({ sender: "shell" }), 4);
  assert.equal(settings.readIdleSiteSleepMinutes({}), 0);
  f.clients[0]!.exec("CREATE TEMP TRIGGER reject_view_menu BEFORE UPDATE ON tovu_desktop_site_view_settings BEGIN SELECT RAISE(ABORT, 'private detail'); END");
  const items = choices.map(({ id }) => ({ id, checked: false }));
  choices[0]!.click({ checked: true, menu: { items } });
  assert.equal(items[3]!.checked, true, "native menu restores its last successful save");
  assert.equal(settings.readMaximumLiveSiteViews({}), 4, "rejected menu save leaves the persisted choice intact");
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /app\.db/);
  assert.ok(!errors[0]!.includes("private detail"));
  assert.equal(fs.readFileSync(f.legacyPath, "utf8"), '{"maximumLiveSiteViews":2,"idleSiteSleepMinutes":0}');
  await settings.close({});
});

test('T01: telemetry imports identity and decision once and observes independent SQL saves', async t => {
  const consent = { crashes: true, usage: false, installationId: 'existing-install', decidedAt: '2026-10-01T00:00:00Z' };
  const legacy = JSON.stringify({ automaticUpdates: false, productTelemetry: consent });
  const f = fixture({ t, legacy });
  const first = await openDesktopAppDatabase(f);
  const second = await openDesktopAppDatabase(f);
  assert.deepEqual(first.readProductTelemetry({}), consent);
  assert.equal(fs.readFileSync(f.legacyPath, "utf8"), legacy);
  second.writeProductTelemetry({ patch: { usage: true } });
  assert.deepEqual(first.readProductTelemetry({}), { ...consent, usage: true, decidedAt: second.readProductTelemetry({}).decidedAt });
  first.writeProductTelemetry({ patch: { crashes: false } });
  assert.equal(second.readProductTelemetry({}).usage, true);
  assert.equal(second.readProductTelemetry({}).installationId, 'existing-install');
  second.writeProductTelemetry({ patch: { usage: false } });
  assert.equal(first.readProductTelemetry({}).installationId, null);
  first.close({}); second.close({});
  fs.writeFileSync(f.legacyPath, '{broken stale consent');
  const restarted = await openDesktopAppDatabase(f);
  assert.equal(restarted.readProductTelemetry({}).crashes, false);
  assert.equal(restarted.readProductTelemetry({}).usage, false);
  assert.equal(restarted.readAutomaticUpdates({}), false);
  assert.ok(restarted.readProductTelemetry({}).decidedAt);
});

test('T01: telemetry defaults deny sharing and malformed switches cannot grant permission', async t => {
  for (const productTelemetry of [undefined, null, [], { crashes: 'true', usage: 1, installationId: 7, decidedAt: false }]) {
    const f = fixture({ t, legacy: JSON.stringify({ productTelemetry }) });
    const store = await openDesktopAppDatabase(f);
    assert.deepEqual(store.readProductTelemetry({}), { crashes: false, usage: false, installationId: null, decidedAt: null });
    const saved = store.writeProductTelemetry({ patch: { usage: true } });
    assert.equal(saved.usage, true);
    assert.ok(saved.installationId);
    assert.ok(saved.decidedAt);
    assert.equal(store.writeProductTelemetry({ patch: { crashes: true } }).installationId, saved.installationId);
    assert.equal(fs.readFileSync(f.legacyPath, 'utf8'), JSON.stringify({ productTelemetry }));
  }
});

async function roundThreeProfile({ f }: { f: ReturnType<typeof fixture> }, _optional = {}) {
  const { migrate } = await import('@jini-ai/db/migrate');
  const { sqliteKernel } = await import('@jini-ai/db/kernel/sqlite');
  const client = f.open(path.join(f.userDataDir, 'app.db'), {});
  // The object-input facade takes the ledger with the required kernel and steps.
  await migrate({ kernel: sqliteKernel<unknown>({ source: client }), steps: DESKTOP_APP_MIGRATIONS.slice(0, 2),
    ledgerTable: DESKTOP_APP_LEDGER }, { appName: 'Tovu' });
  client.exec('INSERT INTO tovu_desktop_settings VALUES (1, 0); INSERT INTO tovu_desktop_site_view_settings VALUES (1, 4, 30)');
  client.close();
}

test('T01: round-three consent import retries atomically after interruption without resetting SQL settings', async t => {
  const consent = { crashes: true, usage: true, installationId: 'preserved', decidedAt: 'earlier' };
  const legacy = JSON.stringify({ automaticUpdates: true, maximumLiveSiteViews: 1, productTelemetry: consent });
  const f = fixture({ t, legacy });
  await roundThreeProfile({ f });
  fs.writeFileSync(f.legacyPath, '{broken');
  await assert.rejects(openDesktopAppDatabase(f), /desktop-preferences\.json/);
  assert.equal(f.clients.at(-1)!.open, false);
  fs.writeFileSync(f.legacyPath, legacy);
  await assert.rejects(openDesktopAppDatabase(f, { readLegacy: () => {
    f.clients.at(-1)!.exec("CREATE TEMP TRIGGER interrupt_consent BEFORE INSERT ON tovu_desktop_product_consent BEGIN SELECT RAISE(ABORT, 'private detail'); END");
    return { state: 'ok', value: JSON.parse(legacy) };
  } }), /app\.db/);
  assert.equal(f.clients.at(-1)!.open, false);
  const recovered = await openDesktopAppDatabase(f);
  assert.deepEqual(recovered.readProductTelemetry({}), consent);
  assert.equal(recovered.readAutomaticUpdates({}), false);
  assert.equal(recovered.readMaximumLiveSiteViews({}), 4);
  assert.equal(recovered.readIdleSiteSleepMinutes({}), 30);
  assert.equal(fs.readFileSync(f.legacyPath, 'utf8'), legacy);
});

test('T01: telemetry SQL failures preserve consent and redact driver details', async t => {
  const f = fixture({ t });
  const store = await openDesktopAppDatabase(f);
  const original = store.readProductTelemetry({});
  for (const patch of [false, null, [], { usage: 'yes' }, { usage: null }, { secret: true }]) {
    assert.throws(() => store.writeProductTelemetry({ patch: patch as unknown as { usage: boolean } }));
  }
  f.clients[0]!.exec("CREATE TEMP TRIGGER reject_consent BEFORE UPDATE ON tovu_desktop_product_consent BEGIN SELECT RAISE(ABORT, 'private consent detail'); END");
  assert.throws(() => store.writeProductTelemetry({ patch: { crashes: true } }), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /sharing|consent/i);
    assert.match(error.message, /app\.db/);
    assert.doesNotMatch(error.message, /private consent detail/);
    return true;
  });
  assert.deepEqual(store.readProductTelemetry({}), original);
  store.close({});
  assert.throws(() => store.readProductTelemetry({}));
});

test('T01: native sharing menu persists SQL, rolls back failed saves and retains legacy bytes', async t => {
  const legacy = JSON.stringify({ productTelemetry: { crashes: false, usage: false, installationId: null, decidedAt: 'before' } });
  const f = fixture({ t, legacy });
  const settings = createDesktopAppDatabaseBinding({ userDataDir: () => f.userDataDir, locale: () => 'en', openSqlite: f.open });
  await settings.initialize({});
  t.after(() => settings.close({}));
  const changed: unknown[] = [], errors: unknown[] = [];
  const menu = desktopSettingsMenu({ locale: 'en', preferencePath: f.legacyPath,
    product: { launch: {}, consentChanged: value => { changed.push(value); } },
    setAutomaticUpdates() {}, showErrorBox: value => { errors.push(value); },
  }, { readAutomatic: () => settings.readAutomaticUpdates({}), readViewMaximum: () => settings.readMaximumLiveSiteViews({}),
    readSharing: () => settings.readProductTelemetry({}), writeSharing: ({ patch }) => settings.writeProductTelemetry({ patch }),
  });
  const usage = menu.submenu[2] as { click(item: { checked: boolean }): void };
  usage.click({ checked: true });
  assert.equal(settings.readProductTelemetry({}).usage, true);
  assert.equal(changed.length, 1);
  f.clients[0]!.exec("CREATE TEMP TRIGGER reject_menu_consent BEFORE UPDATE ON tovu_desktop_product_consent BEGIN SELECT RAISE(ABORT, 'private menu detail'); END");
  const checkbox = { checked: false };
  usage.click(checkbox);
  assert.equal(checkbox.checked, true);
  assert.equal(settings.readProductTelemetry({}).usage, true);
  assert.equal(changed.length, 1);
  assert.equal(errors.length, 1);
  assert.doesNotMatch(JSON.stringify(errors), /private menu detail/);
  assert.equal(fs.readFileSync(f.legacyPath, 'utf8'), legacy);
});

test("T01 gap: scalar legacy snapshots refuse import and remain retryable", async t => {
  for (const value of [0, true]) {
    const f = fixture({ t });
    await assert.rejects(openDesktopAppDatabase(f, { readLegacy: () => ({ state: "ok", value }) }), {
      name: "DesktopAppSettingsError",
      message: "Cannot import desktop-preferences.json. Repair the file or restore a backup, then restart Tovu.",
    });
    assert.equal(f.clients[0]!.open, false);
    const repaired = await openDesktopAppDatabase(f, {
      readLegacy: () => ({ state: "ok", value: { automaticUpdates: false } }),
    });
    assert.equal(repaired.readAutomaticUpdates({}), false);
  }
});

test("T01 gap: missing and invalid update rows fail closed instead of reporting disabled", async t => {
  const f = fixture({ t });
  const store = await openDesktopAppDatabase(f);
  const db = f.clients[0]!;
  for (const value of [-1, 2, 0.5]) {
    db.prepare("UPDATE tovu_desktop_settings SET automatic_updates = ? WHERE id = 1").run(value);
    assert.throws(() => store.readAutomaticUpdates({}), error => settingsFailure({ error,
      name: "DesktopAppSettingsError", message: APP_OPEN_ERROR, cause: "Desktop update settings row is absent or invalid",
    }));
  }
  db.exec("DELETE FROM tovu_desktop_settings WHERE id = 1");
  assert.throws(() => store.readAutomaticUpdates({}), error => settingsFailure({ error,
    name: "DesktopAppSettingsError", message: APP_OPEN_ERROR, cause: "Desktop update settings row is absent or invalid",
  }));
  assert.throws(() => store.writeAutomaticUpdates({ enabled: false }), error => settingsFailure({ error,
    name: "DesktopAppSettingsError", message: "Could not save update preference (app.db).", cause: "Desktop update settings row is absent",
  }));
  assert.deepEqual(db.prepare("SELECT * FROM tovu_desktop_settings").all(), []);
  db.exec("INSERT INTO tovu_desktop_settings VALUES (1, 1)");
  store.writeAutomaticUpdates({ enabled: false });
  assert.equal(store.readAutomaticUpdates({}), false);
});

test("T01 gap: nonboolean update choices cannot overwrite the committed value", async t => {
  const f = fixture({ t });
  const store = await openDesktopAppDatabase(f);
  for (const enabled of [undefined, null, 0, 1, "false", [], {}]) {
    assert.throws(() => store.writeAutomaticUpdates({ enabled: enabled as unknown as boolean }), error => settingsFailure({ error,
      name: "DesktopAppSettingsError", message: "Could not save update preference (app.db).", cause: "The desktop update choice must be boolean",
    }));
    assert.equal(store.readAutomaticUpdates({}), true);
  }
});

test("T01 gap: each corrupt site-view field and a missing row reject both live reads", async t => {
  const f = fixture({ t });
  const store = await openDesktopAppDatabase(f);
  const db = f.clients[0]!;
  for (const [maximum, sleep] of [[1.5, 10], [0, 10], [6, 10], [3, 15]]) {
    db.prepare("UPDATE tovu_desktop_site_view_settings SET maximum_live_site_views = ?, idle_site_sleep_minutes = ? WHERE id = 1")
      .run(maximum, sleep);
    for (const read of [() => store.readMaximumLiveSiteViews({}), () => store.readIdleSiteSleepMinutes({})]) {
      assert.throws(read, error => settingsFailure({ error, message: APP_OPEN_ERROR, cause: "Desktop site-view settings row is absent or invalid" }));
    }
  }
  db.exec("DELETE FROM tovu_desktop_site_view_settings WHERE id = 1");
  assert.throws(() => store.readMaximumLiveSiteViews({}), error => settingsFailure({ error,
    message: APP_OPEN_ERROR, cause: "Desktop site-view settings row is absent or invalid",
  }));
  assert.throws(() => store.readIdleSiteSleepMinutes({}), error => settingsFailure({ error,
    message: APP_OPEN_ERROR, cause: "Desktop site-view settings row is absent or invalid",
  }));
  db.exec("INSERT INTO tovu_desktop_site_view_settings VALUES (1, 4, 30)");
  assert.equal(store.readMaximumLiveSiteViews({}), 4);
  assert.equal(store.readIdleSiteSleepMinutes({}), 30);
});

test("T01 gap: site-view writes refuse a missing import marker and recover after repair", async t => {
  const f = fixture({ t });
  const store = await openDesktopAppDatabase(f);
  const db = f.clients[0]!;
  db.exec("DELETE FROM tovu_desktop_site_view_settings WHERE id = 1");
  for (const save of [() => store.writeMaximumLiveSiteViews({ maximumLiveSiteViews: 4 }),
    () => store.writeIdleSiteSleepMinutes({ idleSiteSleepMinutes: 30 })]) {
    assert.throws(save, error => settingsFailure({ error, message: SITE_VIEW_SAVE_ERROR, cause: "Desktop site-view settings row is absent" }));
  }
  assert.deepEqual(db.prepare("SELECT * FROM tovu_desktop_site_view_settings").all(), []);
  db.exec("INSERT INTO tovu_desktop_site_view_settings VALUES (1, 2, 5)");
  assert.equal(store.writeMaximumLiveSiteViews({ maximumLiveSiteViews: 4 }), 4);
  assert.equal(store.writeIdleSiteSleepMinutes({ idleSiteSleepMinutes: 30 }), 30);
  assert.equal(store.readMaximumLiveSiteViews({}), 4);
  assert.equal(store.readIdleSiteSleepMinutes({}), 30);
});

test("T01 gap: an ignored consent update cannot acknowledge a decision that was never saved", async t => {
  const consent = { crashes: true, usage: false, installationId: "retained-install", decidedAt: "before" };
  const f = fixture({ t, legacy: JSON.stringify({ productTelemetry: consent }) });
  const app = await openDesktopAppDatabase(f);
  const db = f.clients[0]!;
  const settings = productTelemetrySettingsHandle({ db, locale: "en" }, {
    uuid: () => assert.fail("An existing identity must be retained"), now: () => "2026-11-30T12:00:00Z",
  });
  // Unlike ABORT, IGNORE returns normally with zero changes: the host must check the write receipt.
  db.exec("CREATE TEMP TRIGGER ignore_consent BEFORE UPDATE ON tovu_desktop_product_consent BEGIN SELECT RAISE(IGNORE); END");
  assert.throws(() => settings.writeProductTelemetry({ patch: { usage: true } }), error => settingsFailure({ error,
    message: "Cannot save sharing consent in app.db. No choice was changed. Check the app data folder permissions and try again.",
    cause: "Desktop sharing consent row is absent",
  }));
  assert.deepEqual(app.readProductTelemetry({}), consent);
  db.exec("DROP TRIGGER ignore_consent");
  const expected = { crashes: true, usage: true, installationId: "retained-install", decidedAt: "2026-11-30T12:00:00Z" };
  assert.deepEqual(settings.writeProductTelemetry({ patch: { usage: true } }), expected);
  assert.deepEqual(app.readProductTelemetry({}), expected);
});
