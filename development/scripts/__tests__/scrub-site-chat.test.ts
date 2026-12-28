import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openNativeSqlite } from "../../../apps/website/src/platform/db/kernel/drivers/sqlite.js";
import { scrubSiteChat } from "../scrub-site-chat.js";

const credential = "Bearer fixture_test_credential";
const masked = "Bearer [token removed]";

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "chat-scrub-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filePath = join(directory, "chat.db");
  const db = openNativeSqlite(filePath);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE ai_chats (id TEXT PRIMARY KEY, title TEXT, title_source TEXT);
    CREATE TABLE ai_chat_messages (
      id TEXT PRIMARY KEY, role TEXT, run_status TEXT, content TEXT, events_json TEXT
    );
  `);
  t.after(() => db.close());
  return { directory, filePath, db };
}

test("a preview and scrub count changed rows, preserve other fields, and retain a pre-change copy", async t => {
  const { directory, filePath, db } = fixture(t);
  const saved = `[ { "kind": "tool_result", "content": "refused: ${credential}", "isError": true }, { "kind": "text", "text": "${credential}" } ]`;
  const insert = db.prepare("INSERT INTO ai_chat_messages VALUES (?, ?, ?, ?, ?)");
  insert.run("tool", "assistant", "succeeded", credential, saved);
  insert.run("run", "assistant", "failed", "", `[{"kind":"status","label":"failed","detail":"${credential}"}]`);
  insert.run("user", "user", null, credential, saved);
  db.prepare("INSERT INTO ai_chats VALUES ('secret', ?, 'manual'), ('clean', '  clean  ', 'auto')").run(`  ${credential}  `);
  const query = "SELECT title, title_source FROM ai_chats ORDER BY id";
  const opts = { backupDirectory: directory };
  const counts = { titles: 1, errorRows: 2 };

  assert.deepEqual(await scrubSiteChat({ filePath }), counts);
  assert.deepEqual(readdirSync(directory).filter(name => name.startsWith("chat-scrub-")), []);
  assert.equal(db.prepare(query).all().length, 2);
  assert.deepEqual(await scrubSiteChat({ filePath }, opts), counts);
  assert.deepEqual(db.prepare(query).all(), [
    { title: "  clean  ", title_source: "auto" },
    { title: `  ${masked}  `, title_source: "manual" },
  ]);
  assert.deepEqual(db.prepare("SELECT content, events_json FROM ai_chat_messages ORDER BY id").all(), [
    { content: "", events_json: `[{"kind":"status","label":"failed","detail":"${masked}"}]` },
    { content: credential, events_json: saved.replace(`refused: ${credential}`, `refused: ${masked}`) },
    { content: credential, events_json: saved },
  ]);
  const backups = readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory());
  assert.equal(backups.length, 1);
  const backup = openNativeSqlite(join(directory, backups[0].name, "chat.db"), { readonly: true });
  try {
    assert.deepEqual(backup.prepare(query).all(), [
      { title: "  clean  ", title_source: "auto" },
      { title: `  ${credential}  `, title_source: "manual" },
    ]);
  } finally {
    backup.close();
  }
  assert.deepEqual(await scrubSiteChat({ filePath }), { titles: 0, errorRows: 0 });
});

test("a malformed event aborts the transaction even after a title would have changed", async t => {
  const { directory, filePath, db } = fixture(t);
  db.prepare("INSERT INTO ai_chats VALUES ('secret', ?, 'manual')").run(credential);
  db.prepare("INSERT INTO ai_chat_messages VALUES ('bad', 'assistant', 'failed', '', ?)").run("[");
  await assert.rejects(scrubSiteChat({ filePath }, { backupDirectory: directory }), /Invalid saved chat events/);
  assert.equal(db.prepare("SELECT title FROM ai_chats").pluck().get(), credential);
});
