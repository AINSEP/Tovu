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
  assert.deepEqual(tables.map(row => (row as { name: string }).name).sort(), [DESKTOP_APP_LEDGER, "tovu_desktop_settings"].sort());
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
