/** T01: profile geometry carry-over uses real SQLite and retained legacy snapshots. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { migrate } from "@jini-ai/db/migrate";
import { openNativeSqlite, type NativeSqliteDatabase } from "../../website/src/platform/db/kernel/drivers/sqlite.ts";
import { openDesktopAppDatabase } from "./desktop-app-database.ts";
import { DESKTOP_APP_LEDGER, DESKTOP_APP_MIGRATIONS } from "./app-migrations/index.ts";

const ORIGINAL = { x: -1100, y: 80, width: 1000, height: 750 };
const CHANGED = { x: 140, y: 90, width: 1200, height: 800 };

function fixture({ t, legacy }: { t: TestContext; legacy?: string }, _optional = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-bounds-db-"));
  const boundsPath = path.join(userDataDir, "window-bounds.json");
  if (legacy !== undefined) fs.writeFileSync(boundsPath, legacy);
  const clients: NativeSqliteDatabase[] = [];
  const open: typeof openNativeSqlite = (file, options) => {
    const client = openNativeSqlite(file, options); clients.push(client); return client;
  };
  t.after(() => {
    for (const client of clients) if (client.open) client.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });
  return { userDataDir, boundsPath, clients, open, locale: "en" };
}

/** An actual round-four database: all previous imports finished before geometry was in SQL. */
async function roundFourProfile({ f }: { f: ReturnType<typeof fixture> }, _optional = {}) {
  const db = f.open(path.join(f.userDataDir, "app.db"), {});
  // The object-input facade takes the ledger with the required kernel and steps.
  await migrate({ kernel: sqliteKernel<unknown>({ source: db }), steps: DESKTOP_APP_MIGRATIONS.slice(0, 3),
    ledgerTable: DESKTOP_APP_LEDGER }, { appName: "Tovu" });
  db.exec("INSERT INTO tovu_desktop_settings VALUES (1, 0)");
  db.exec("INSERT INTO tovu_desktop_site_view_settings VALUES (1, 4, 30)");
  db.exec("INSERT INTO tovu_desktop_product_consent VALUES (1, 0, 1, 'existing-install', '2026-11-29')");
  db.close();
}

test("T01: window geometry imports once, retains legacy bytes and observes independent SQL saves", async t => {
  const legacy = JSON.stringify({ ...ORIGINAL, future: "retain" }, null, 2);
  const f = fixture({ t, legacy });
  const first = await openDesktopAppDatabase(f);
  const second = await openDesktopAppDatabase(f);
  assert.deepEqual(first.readWindowBounds({}), ORIGINAL);
  first.writeWindowBounds({ bounds: CHANGED });
  assert.deepEqual(second.readWindowBounds({}), CHANGED);
  assert.equal(fs.readFileSync(f.boundsPath, "utf8"), legacy);
  first.close({}); second.close({});
  fs.writeFileSync(f.boundsPath, "{broken retained snapshot");
  const restarted = await openDesktopAppDatabase(f, { readLegacyBounds: () => assert.fail("Completed geometry must not read JSON") });
  assert.deepEqual(restarted.readWindowBounds({}), CHANGED);
  const isolated = await openDesktopAppDatabase(fixture({ t, legacy: JSON.stringify(ORIGINAL) }));
  assert.deepEqual(isolated.readWindowBounds({}), ORIGINAL);
});

test("T01: absent or damaged geometry completes import as absent and never revives a later JSON file", async t => {
  for (const legacy of [undefined, "{bad", "null", "[]", "42", '{"x":0,"y":0,"width":900}', '{"x":0,"y":0,"width":1e999,"height":700}']) {
    const f = fixture({ t, legacy });
    const first = await openDesktopAppDatabase(f);
    assert.equal(first.readWindowBounds({}), null, String(legacy));
    if (legacy !== undefined) assert.equal(fs.readFileSync(f.boundsPath, "utf8"), legacy);
    first.close({});
    fs.writeFileSync(f.boundsPath, JSON.stringify(ORIGINAL));
    const restarted = await openDesktopAppDatabase(f);
    assert.equal(restarted.readWindowBounds({}), null);
    restarted.writeWindowBounds({ bounds: CHANGED });
    assert.deepEqual(restarted.readWindowBounds({}), CHANGED);
  }
});

test("T01: unreadable geometry preserves the safe cache policy without blocking boot", async t => {
  const f = fixture({ t });
  fs.mkdirSync(f.boundsPath);
  const store = await openDesktopAppDatabase(f);
  assert.equal(store.readWindowBounds({}), null);
  assert.ok(fs.statSync(f.boundsPath).isDirectory());
  store.close({}); fs.rmdirSync(f.boundsPath);
  fs.writeFileSync(f.boundsPath, JSON.stringify(ORIGINAL));
  assert.equal((await openDesktopAppDatabase(f)).readWindowBounds({}), null);
});

test("T01: round-four bounds import retries atomically without rereading preferences or resetting SQL choices", async t => {
  const f = fixture({ t, legacy: JSON.stringify(ORIGINAL) });
  await roundFourProfile({ f });
  fs.writeFileSync(path.join(f.userDataDir, "desktop-preferences.json"), "{broken stale preferences");
  await assert.rejects(openDesktopAppDatabase(f, { readLegacyBounds: () => {
    f.clients[1]!.exec("CREATE TEMP TRIGGER interrupt_bounds BEFORE INSERT ON tovu_desktop_window_bounds BEGIN SELECT RAISE(ABORT, 'private import detail'); END");
    return ORIGINAL;
  } }), /app\.db/);
  assert.equal(f.clients[1]!.open, false);
  const store = await openDesktopAppDatabase(f);
  assert.deepEqual(store.readWindowBounds({}), ORIGINAL);
  assert.equal(store.readAutomaticUpdates({}), false);
  assert.equal(store.readMaximumLiveSiteViews({}), 4);
  assert.equal(store.readIdleSiteSleepMinutes({}), 30);
  assert.deepEqual(store.readProductTelemetry({}), { crashes: false, usage: true, installationId: "existing-install", decidedAt: "2026-11-29" });
  assert.equal(fs.readFileSync(f.boundsPath, "utf8"), JSON.stringify(ORIGINAL));
});

test("T01: interrupted initial geometry import rolls back all new settings and its completion marker", async t => {
  const f = fixture({ t, legacy: JSON.stringify(ORIGINAL) });
  fs.writeFileSync(path.join(f.userDataDir, "desktop-preferences.json"), '{"automaticUpdates":false}');
  await assert.rejects(openDesktopAppDatabase(f, { readLegacyBounds: () => {
    f.clients[0]!.exec("CREATE TEMP TRIGGER interrupt_bounds BEFORE INSERT ON tovu_desktop_window_bounds BEGIN SELECT RAISE(ABORT, 'interrupted geometry'); END");
    return ORIGINAL;
  } }), /app\.db/);
  assert.equal(f.clients[0]!.open, false);
  const db = f.open(path.join(f.userDataDir, "app.db"), {});
  for (const table of ["tovu_desktop_settings", "tovu_desktop_site_view_settings", "tovu_desktop_product_consent", "tovu_desktop_window_bounds"]) {
    assert.deepEqual(db.prepare(`SELECT * FROM ${table}`).all(), [], table);
  }
  db.close();
  const repaired = await openDesktopAppDatabase(f);
  assert.equal(repaired.readAutomaticUpdates({}), false);
  assert.deepEqual(repaired.readWindowBounds({}), ORIGINAL);
});

test("T01: rejected bounds saves preserve the entire rectangle and redact driver details", async t => {
  const f = fixture({ t, legacy: JSON.stringify(ORIGINAL) });
  const store = await openDesktopAppDatabase(f);
  f.clients[0]!.exec("CREATE TEMP TRIGGER reject_bounds BEFORE UPDATE ON tovu_desktop_window_bounds BEGIN SELECT RAISE(ABORT, 'private driver detail'); END");
  assert.throws(() => store.writeWindowBounds({ bounds: CHANGED }), error => {
    assert.ok(error instanceof Error); assert.match(error.message, /window.*app\.db/);
    assert.ok(!error.message.includes("private driver detail")); return true;
  });
  assert.deepEqual(store.readWindowBounds({}), ORIGINAL);
  f.clients[0]!.exec("DROP TRIGGER reject_bounds");
  for (const bounds of [{ ...CHANGED, width: Infinity }, { ...CHANGED, x: NaN }]) {
    assert.throws(() => store.writeWindowBounds({ bounds }), /app\.db/);
    assert.deepEqual(store.readWindowBounds({}), ORIGINAL);
  }
  store.writeWindowBounds({ bounds: CHANGED });
  assert.deepEqual(store.readWindowBounds({}), CHANGED);
  assert.equal(fs.readFileSync(f.boundsPath, "utf8"), JSON.stringify(ORIGINAL));
  store.close({});
  assert.throws(() => store.writeWindowBounds({ bounds: ORIGINAL }), /app\.db/);
});

test("T01: invalid or unavailable SQL geometry reads as absent without reviving JSON", async t => {
  const f = fixture({ t, legacy: JSON.stringify(ORIGINAL) });
  const store = await openDesktopAppDatabase(f);
  f.clients[0]!.exec("UPDATE tovu_desktop_window_bounds SET width = NULL WHERE id = 1");
  assert.equal(store.readWindowBounds({}), null);
  f.clients[0]!.exec("DROP TABLE tovu_desktop_window_bounds");
  assert.equal(store.readWindowBounds({}), null);
  assert.equal(fs.readFileSync(f.boundsPath, "utf8"), JSON.stringify(ORIGINAL));
});

test("T01 gap: bounds saves reject a missing import marker and recover after its repair", async t => {
  const f = fixture({ t, legacy: JSON.stringify(ORIGINAL) });
  const store = await openDesktopAppDatabase(f);
  const db = f.clients[0]!;
  db.exec("DELETE FROM tovu_desktop_window_bounds WHERE id = 1");
  assert.equal(store.readWindowBounds({}), null);
  assert.throws(() => store.writeWindowBounds({ bounds: CHANGED }), error => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "Cannot save the window position in app.db. The previous position was kept. Check the app data folder permissions and try again.");
    assert.ok(error.cause instanceof Error);
    assert.equal(error.cause.message, "The sites-home rectangle import marker is absent");
    return true;
  });
  assert.deepEqual(db.prepare("SELECT * FROM tovu_desktop_window_bounds").all(), []);
  db.prepare("INSERT INTO tovu_desktop_window_bounds (id, x, y, width, height) VALUES (1, ?, ?, ?, ?)")
    .run(ORIGINAL.x, ORIGINAL.y, ORIGINAL.width, ORIGINAL.height);
  store.writeWindowBounds({ bounds: CHANGED });
  assert.deepEqual(store.readWindowBounds({}), CHANGED);
  assert.deepEqual(db.prepare("SELECT x, y, width, height FROM tovu_desktop_window_bounds WHERE id = 1").get(), CHANGED);
  assert.equal(fs.readFileSync(f.boundsPath, "utf8"), JSON.stringify(ORIGINAL));
});
