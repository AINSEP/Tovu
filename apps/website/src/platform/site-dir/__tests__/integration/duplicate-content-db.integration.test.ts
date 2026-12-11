import "../helpers/isolated-catalog-home.js";
import { resolveSiteDatabasePaths } from "../../site-databases.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import Database from "better-sqlite3";
import { sqlitePrototype } from "#src/platform/db/kernel/__tests__/sqlite-prototype";

import { migrateSqliteContentFile, openSqliteContentConnection } from "../../../db/sqlite/content-db.js";
import { InternalError } from "../../errors.js";
import { openChatDb } from "../../../db/sqlite/chat-db.js";
import { initSite } from "#src/server/runtime/composition/site-dir";
import { duplicateContentDb } from "../../duplicate-content-db.js";
import { testCopyPorts } from "../../../db/sqlite/__tests__/helpers/copy-ports.js";

/**
 * @file `duplicateContentDb` — TDD certification for the `content.db` half of `duplicateSite`.
 *
 * Covers the three claims a filesystem-only copy could not make good on: (1) chat/session history
 * is excluded from the copy even though it physically exists in the source (not merely "the
 * function ran without throwing" — the adversarial case here is real rows present in the excluded
 * tables), (2) real content survives the copy byte-for-byte-equivalent (row counts, values), and
 * (3) everything the purge is NOT aimed at survives — plugin business data and, adversarially, a
 * table this repository has never heard of. Every assertion reads real database state via a fresh
 * SQLite connection, never a log line.
 */

function mkTempParent(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "tovu-duplicate-content-db-"));
}

/** Builds a real site via `initSite` (real starter-template seed: one workspace, N posts, one
 *  presentation row) and inserts one fake row into each of the three raw-SQL chat/session tables
 *  directly — the same tables `platform/db/__tests__/schema-migration-drift.test.ts`'s own
 *  `RAW_SQL_MANAGED_TABLES` registry documents (that constant lives there, in the drift guard, and
 *  nowhere else; `db/migration/manifest.ts` has never declared it).
 *  Returns the site's `content.db` path. */
async function buildSourceWithChatHistory(parent: string): Promise<string> {
  const { dir } = await initSite({ dir: path.join(parent, "source"), name: "Source Site" }, { withSampleContent: true });
  const dbPath = resolveSiteDatabasePaths({ dir }).contentDbPath;

  // A site's boot drops the ai_chats/ai_chat_messages/assistant_agent_sessions tables from
  // content.db while they are empty (migration step `0002_drop_empty_legacy_chat_tables`). Open the
  // file through `openChatDb`, which creates them when absent (the same DDL as legacy migrations
  // 0023/0051), to model a PRE-split install whose content.db still holds real rows.
  const raw = openChatDb({ filePath: dbPath });
  try {
    const now = Date.now();
    raw
      .prepare(
        `INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, title, title_source, created_at, updated_at)
         VALUES ('chat-1', 'ws-1', 'user', 'user-1', 'A real conversation', 'fallback', ?, ?)`
      )
      .run(now, now);
    raw
      .prepare(
        `INSERT INTO ai_chat_messages (id, conversation_id, role, content, position, created_at)
         VALUES ('msg-1', 'chat-1', 'user', 'do not duplicate me', 0, ?)`
      )
      .run(now);
    raw
      .prepare(
        `INSERT INTO assistant_agent_sessions (conversation_id, agent_id, session_id, updated_at)
         VALUES ('chat-1', 'agent-1', 'cli-session-1', ?)`
      )
      .run(now);
  } finally {
    raw.close();
  }
  return dbPath;
}

test("chat/session history rows do not survive the copy, even though the source really has them", async () => {
  const parent = mkTempParent();
  try {
    const sourceDbPath = await buildSourceWithChatHistory(parent);
    const targetDbPath = path.join(parent, "target-content.db");

    await duplicateContentDb({ sourceDbPath, targetDbPath });

    const copy = new Database(targetDbPath, { readonly: true });
    try {
      const chatCount = (copy.prepare(`SELECT COUNT(*) AS c FROM ai_chats`).get() as { c: number }).c;
      const messageCount = (copy.prepare(`SELECT COUNT(*) AS c FROM ai_chat_messages`).get() as { c: number }).c;
      const sessionCount = (copy.prepare(`SELECT COUNT(*) AS c FROM assistant_agent_sessions`).get() as { c: number }).c;
      assert.equal(chatCount, 0, "ai_chats must be empty in the duplicate");
      assert.equal(messageCount, 0, "ai_chat_messages must be empty in the duplicate");
      assert.equal(sessionCount, 0, "assistant_agent_sessions must be empty in the duplicate");
    } finally {
      copy.close();
    }

    // The SOURCE must be completely untouched — this function must never mutate what it reads from.
    const source = new Database(sourceDbPath, { readonly: true });
    try {
      const stillThere = (source.prepare(`SELECT COUNT(*) AS c FROM ai_chats`).get() as { c: number }).c;
      assert.equal(stillThere, 1, "the source's own chat row must be untouched");
    } finally {
      source.close();
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("real content (posts, workspace, presentation) survives the copy intact, including live WAL commits", async () => {
  const parent = mkTempParent();
  try {
    const sourceDbPath = await buildSourceWithChatHistory(parent);
    const targetDbPath = path.join(parent, "target-content.db");
    const source = new Database(sourceDbPath);
    try {
      source.pragma("journal_mode = WAL");
      source.pragma("wal_checkpoint(TRUNCATE)");
      source.pragma("wal_autocheckpoint = 0");
      const mainBytes = fs.readFileSync(sourceDbPath);
      source.transaction(() => {
        source.prepare("UPDATE posts SET title = ?, body_json = ?").run("WAL-only distinctive title", JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body committed in the live WAL" }] }] }));
        source.prepare("UPDATE workspaces SET name = ?").run("Distinctive workspace in WAL");
        source.prepare("UPDATE presentation_settings SET active_theme_id = ?, updated_at = ?").run("distinctive-theme", "2026-01-02T03:04:05.000Z");
      })();
      assert.ok(fs.statSync(`${sourceDbPath}-wal`).size > 32, "precondition: committed data is in a live WAL");
      assert.deepEqual(fs.readFileSync(sourceDbPath), mainBytes, "precondition: main file has not checkpointed those commits");

      await duplicateContentDb({ sourceDbPath, targetDbPath });

      const copy = new Database(targetDbPath, { readonly: true });
      try {
        for (const [table, key] of [["posts", "id"], ["workspaces", "id"], ["presentation_settings", "workspace_id"]]) {
          const expected = source.prepare(`SELECT * FROM ${table} ORDER BY ${key}`).all();
          assert.ok(expected.length > 0, `${table} must have distinctive source rows`);
          assert.deepEqual(copy.prepare(`SELECT * FROM ${table} ORDER BY ${key}`).all(), expected, `${table} rows must survive intact`);
        }
      } finally {
        copy.close();
      }
    } finally {
      source.close();
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("the copy passes integrity_check and keeps the migrator's bookkeeping table intact", async () => {
  const parent = mkTempParent();
  try {
    const sourceDbPath = await buildSourceWithChatHistory(parent);
    const targetDbPath = path.join(parent, "target-content.db");

    await duplicateContentDb({ sourceDbPath, targetDbPath });

    const source = new Database(sourceDbPath, { readonly: true });
    const expectedHistory = source.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all();
    source.close();
    assert.ok(expectedHistory.length > 1, "precondition: multiple migrations were applied");
    const copy = new Database(targetDbPath, { readonly: true });
    try {
      assert.deepEqual(copy.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all(), expectedHistory);
      const [integrity] = copy.pragma("integrity_check") as Array<{ integrity_check: string }>;
      assert.equal(integrity.integrity_check, "ok");

      const migrationRows = (copy.prepare(`SELECT COUNT(*) AS c FROM __drizzle_migrations`).get() as { c: number }).c;
      assert.ok(
        migrationRows > 0,
        "__drizzle_migrations must survive the purge — a future openContentDb() must see this db as already migrated"
      );
    } finally {
      copy.close();
    }
    const reopened = openSqliteContentConnection({ filePath: targetDbPath });
    try {
      const report = await migrateSqliteContentFile({ db: reopened, filePath: targetDbPath, ...testCopyPorts({ filePath: targetDbPath }) });
      assert.deepEqual(report.applied, [], "production reopen must not replay migrations");
      assert.deepEqual(reopened.$client.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all(), expectedHistory);
    } finally {
      reopened.$client.close();
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("no stray -wal/-shm sidecar is left next to the finished copy", async () => {
  const parent = mkTempParent();
  try {
    const sourceDbPath = await buildSourceWithChatHistory(parent);
    const targetDbPath = path.join(parent, "target-content.db");

    await duplicateContentDb({ sourceDbPath, targetDbPath });

    assert.equal(fs.existsSync(`${targetDbPath}-wal`), false, "no leftover -wal sidecar");
    assert.equal(fs.existsSync(`${targetDbPath}-shm`), false, "no leftover -shm sidecar");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

/**
 * Plants the raw-SQL tables the PLUGIN system creates in `content.db` at install time, with real
 * rows in each. DDL copied verbatim from `sites/tovu-com/content.db`'s own `sqlite_master` (read
 * read-only on 2026-09-06), so this fixture is the shape a real installed plugin actually leaves
 * behind rather than an invented approximation:
 *
 * - `_plugin_migrations` / `_plugin_identity` — `@jini-ai/db/data-modules`'s `ensureJournal`
 *   and `features/plugins/plugin-identity.ts`. Installed on every site that has ever installed a
 *   plugin; the owner's own site holds 12 and 3 rows respectively.
 * - `p_store__products` / `p_comments__comments` — one plugin's own business data, named
 *   `p_{pluginId}__{table}` by `data-module.ts`'s `fqName`. The owner's site holds 3 products.
 *
 * None of these is declared in `db/schema.sqlite.ts`, and none is chat.
 */
function plantPluginData(dbPath: string): void {
  const raw = new Database(dbPath);
  try {
    raw.exec(`
      CREATE TABLE _plugin_migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plugin_id TEXT NOT NULL,
        table_name TEXT NOT NULL,
        ddl TEXT NOT NULL,
        snapshot_path TEXT,
        at INTEGER NOT NULL
      );
      CREATE TABLE _plugin_identity (
        plugin_id TEXT PRIMARY KEY,
        source_url TEXT NOT NULL,
        publisher TEXT NOT NULL,
        signature TEXT,
        minted_at INTEGER NOT NULL
      );
      CREATE TABLE "p_store__products" ("id" TEXT PRIMARY KEY, "title" TEXT NOT NULL, "price" INTEGER NOT NULL, "stock" INTEGER NOT NULL, "version" INTEGER NOT NULL);
      CREATE TABLE "p_comments__comments" ("id" TEXT PRIMARY KEY, "workspace_id" TEXT NOT NULL, "entry_id" TEXT NOT NULL, "thread_root_id" TEXT NOT NULL, "depth" INTEGER NOT NULL, "status" TEXT NOT NULL, "author_name" TEXT NOT NULL, "body_text" TEXT NOT NULL, "created_at" TEXT NOT NULL, "updated_at" TEXT NOT NULL, "version" INTEGER NOT NULL);
    `);
    const now = Date.now();
    raw
      .prepare(`INSERT INTO _plugin_migrations (plugin_id, table_name, ddl, snapshot_path, at) VALUES ('store', 'p_store__products', 'CREATE TABLE "p_store__products" (...)', NULL, ?)`)
      .run(now);
    raw
      .prepare(`INSERT INTO _plugin_identity (plugin_id, source_url, publisher, signature, minted_at) VALUES ('store', 'https://example.invalid/store', 'Tovu', NULL, ?)`)
      .run(now);
    raw
      .prepare(`INSERT INTO "p_store__products" ("id", "title", "price", "stock", "version") VALUES ('prod-1', 'A real paid product', 4200, 7, 1)`)
      .run();
    raw
      .prepare(
        `INSERT INTO "p_comments__comments" ("id", "workspace_id", "entry_id", "thread_root_id", "depth", "status", "author_name", "body_text", "created_at", "updated_at", "version")
         VALUES ('cmt-1', 'ws-1', 'entry-1', 'cmt-1', 0, 'approved', 'A reader', 'a real published comment', '2026-09-06T00:00:00.000Z', '2026-09-06T00:00:00.000Z', 1)`
      )
      .run();
  } finally {
    raw.close();
  }
}

/**
 * A plugin's business data — products, comments — and the plugin system's own bookkeeping must
 * survive a duplicate. Duplicating a client site with a store must not hand back a store with zero
 * products; re-minting `_plugin_identity` would make an installed plugin look like a first install
 * over tables that already exist, and losing `_plugin_migrations` erases the DDL timeline
 * `data-module.ts` reconciles against.
 *
 * This is the regression for a purge that kept only what `db/schema.sqlite.ts` declares: none of these
 * four tables is declared there, so all four were emptied.
 */
test("plugin tables and their rows survive the copy — a duplicated store keeps its products", async () => {
  const parent = mkTempParent();
  try {
    const sourceDbPath = await buildSourceWithChatHistory(parent);
    plantPluginData(sourceDbPath);
    const targetDbPath = path.join(parent, "target-content.db");

    await duplicateContentDb({ sourceDbPath, targetDbPath });

    const copy = new Database(targetDbPath, { readonly: true });
    try {
      const product = copy.prepare(`SELECT "title", "stock" FROM "p_store__products" WHERE "id" = 'prod-1'`).get() as
        | { title: string; stock: number }
        | undefined;
      assert.deepEqual(product, { title: "A real paid product", stock: 7 }, "the store's product row must survive intact");

      const comment = copy.prepare(`SELECT "body_text" FROM "p_comments__comments" WHERE "id" = 'cmt-1'`).get() as
        | { body_text: string }
        | undefined;
      assert.deepEqual(comment, { body_text: "a real published comment" }, "the comment row must survive intact");

      const migrations = (copy.prepare(`SELECT COUNT(*) AS c FROM _plugin_migrations`).get() as { c: number }).c;
      assert.equal(migrations, 1, "_plugin_migrations must survive — it is the plugin DDL timeline, not chat");

      const identity = (copy.prepare(`SELECT COUNT(*) AS c FROM _plugin_identity`).get() as { c: number }).c;
      assert.equal(identity, 1, "_plugin_identity must survive — a duplicate is not a first install");
    } finally {
      copy.close();
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

/**
 * The adversarial half of the test above, and the reason the fix is an INVERSION rather than a
 * widened keep-list. A keep-list extended with `p_*`/`_plugin_*` would pass the previous test and
 * still empty this table — the exact failure mode `layout.ts` records one level up, where a
 * denylist was replaced rather than lengthened. The purge must name what it deletes; a table
 * nobody has classified is data, and data is kept.
 */
test("a table nobody has classified survives the copy — the purge names what it deletes", async () => {
  const parent = mkTempParent();
  try {
    const sourceDbPath = await buildSourceWithChatHistory(parent);
    const targetDbPath = path.join(parent, "target-content.db");

    const raw = new Database(sourceDbPath);
    try {
      raw.exec(`CREATE TABLE unclassified_ledger (id TEXT PRIMARY KEY, note TEXT NOT NULL)`);
      raw.prepare(`INSERT INTO unclassified_ledger (id, note) VALUES ('row-1', 'authored by something nobody listed')`).run();
    } finally {
      raw.close();
    }

    await duplicateContentDb({ sourceDbPath, targetDbPath });

    const copy = new Database(targetDbPath, { readonly: true });
    try {
      const row = copy.prepare(`SELECT note FROM unclassified_ledger WHERE id = 'row-1'`).get() as { note: string } | undefined;
      assert.deepEqual(
        row,
        { note: "authored by something nobody listed" },
        "an unclassified table's rows must survive — losing a client's data is worse than copying one extra table"
      );
    } finally {
      copy.close();
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

/**
 * The purge set is `chat-orphan-check.ts`'s `CHAT_TABLE_NAMES` and nothing else, so it must not
 * throw against a `content.db` that never had those tables (a future migration dropping them, or a
 * database built by something other than this repo's migrator).
 */
test("a content.db with no chat tables at all duplicates without error", async () => {
  const parent = mkTempParent();
  try {
    const sourceDbPath = await buildSourceWithChatHistory(parent);
    const targetDbPath = path.join(parent, "target-content.db");

    const raw = new Database(sourceDbPath);
    try {
      raw.exec(`DROP TABLE assistant_agent_sessions; DROP TABLE ai_chat_messages; DROP TABLE ai_chats;`);
    } finally {
      raw.close();
    }

    await duplicateContentDb({ sourceDbPath, targetDbPath });

    const source = new Database(sourceDbPath, { readonly: true });
    const expectedHistory = source.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all();
    source.close();
    assert.ok(expectedHistory.length > 1, "precondition: multiple migrations were applied");
    const copy = new Database(targetDbPath, { readonly: true });
    try {
      assert.deepEqual(copy.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all(), expectedHistory);
      const [integrity] = copy.pragma("integrity_check") as Array<{ integrity_check: string }>;
      assert.equal(integrity.integrity_check, "ok");
      const posts = (copy.prepare(`SELECT COUNT(*) AS c FROM posts`).get() as { c: number }).c;
      assert.ok(posts > 0, "content must still be copied when there is nothing to purge");
    } finally {
      copy.close();
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("an existing copy target is refused without overwriting either file", async () => {
  const parent = mkTempParent();
  try {
    const sourceDbPath = await buildSourceWithChatHistory(parent);
    const sourceBytes = fs.readFileSync(sourceDbPath);
    const targetDbPath = path.join(parent, "existing.db");
    fs.writeFileSync(targetDbPath, "existing-target-canary");
    await assert.rejects(duplicateContentDb({ sourceDbPath, targetDbPath }), (error: unknown) => {
      assert.ok(error instanceof InternalError);
      assert.ok(error.message.startsWith(`duplicateContentDb: copying to ${targetDbPath} failed:`));
      return true;
    });
    assert.equal(fs.readFileSync(targetDbPath, "utf8"), "existing-target-canary");
    assert.deepEqual(fs.readFileSync(sourceDbPath), sourceBytes);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

for (const table of ["ai_chats", "ai_chat_messages", "assistant_agent_sessions"]) {
  test(`a partial legacy schema purges ${table} even when the other chat tables are absent`, async (t) => {
    const parent = mkTempParent();
    t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
    const sourceDbPath = path.join(parent, "partial.db");
    const targetDbPath = path.join(parent, "copy.db");
    const source = new Database(sourceDbPath);
    try {
      source.exec(`CREATE TABLE ${table} (id TEXT PRIMARY KEY, note TEXT NOT NULL);
        CREATE TABLE client_records (id TEXT PRIMARY KEY, note TEXT NOT NULL);`);
      source.prepare(`INSERT INTO ${table} VALUES (?, ?)`).run("private-chat", "source-only history");
      source.prepare("INSERT INTO client_records VALUES (?, ?)").run("client-42", "keep this content");
    } finally { source.close(); }

    await duplicateContentDb({ sourceDbPath, targetDbPath });

    const copy = new Database(targetDbPath, { readonly: true });
    const original = new Database(sourceDbPath, { readonly: true });
    try {
      assert.deepEqual(copy.prepare(`SELECT id, note FROM ${table}`).all(), []);
      assert.deepEqual(copy.prepare("SELECT id, note FROM client_records").all(), [{ id: "client-42", note: "keep this content" }]);
      assert.deepEqual(original.prepare(`SELECT id, note FROM ${table}`).all(), [{ id: "private-chat", note: "source-only history" }]);
      assert.deepEqual(original.prepare("SELECT id, note FROM client_records").all(), [{ id: "client-42", note: "keep this content" }]);
    } finally { copy.close(); original.close(); }
  });
}

test("a busy final checkpoint rejects the copy as InternalError and leaves the source unchanged", async (t) => {
  const parent = mkTempParent();
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const sourceDbPath = path.join(parent, "source.db");
  const targetDbPath = path.join(parent, "copy.db");
  const source = new Database(sourceDbPath);
  try {
    source.exec("CREATE TABLE client_records (id TEXT PRIMARY KEY, note TEXT NOT NULL)");
    source.prepare("INSERT INTO client_records VALUES (?, ?)").run("client-42", "keep this content");
  } finally { source.close(); }
  const sourceBytes = fs.readFileSync(sourceDbPath);
  const pragma = sqlitePrototype.pragma;
  let checkpoints = 0;
  // Simulate SQLite's busy result only on the copy's final checkpoint. Keep the copy,
  // purge, compaction and StorageOpError construction real; the subject has no ops injection.
  const fault = t.mock.method(sqlitePrototype, "pragma", function (this: Database.Database, ...args: Parameters<Database.Database["pragma"]>) {
    if (this.name === targetDbPath && args[0] === "wal_checkpoint(TRUNCATE)") {
      checkpoints += 1;
      return [{ busy: 1, log: 1, checkpointed: 0 }];
    }
    return pragma.apply(this, args);
  });
  try {
    await assert.rejects(duplicateContentDb({ sourceDbPath, targetDbPath }), (error: unknown) => {
      assert.ok(error instanceof InternalError);
      assert.equal(error.message, `duplicateContentDb: final WAL checkpoint on ${targetDbPath} reported busy=1`);
      return true;
    });
    assert.equal(checkpoints, 1);
    assert.deepEqual(fs.readFileSync(sourceDbPath), sourceBytes);
  } finally { fault.mock.restore(); }
  const copy = new Database(targetDbPath, { readonly: true });
  try {
    assert.deepEqual(copy.prepare("SELECT id, note FROM client_records").all(), [{ id: "client-42", note: "keep this content" }]);
  } finally { copy.close(); }
});

/**
 * Only a storage-op failure (copy/compact/verify) is translated into `InternalError`; any other
 * failure while making the copy the duplicate's own — here the title-pin reset meeting a
 * `setting_definitions` table without the columns it filters on — reaches the caller as itself,
 * so its real cause is not relabelled as a storage fault.
 */
test("a non-storage failure while finishing the copy propagates as itself, not as InternalError", async () => {
  const parent = mkTempParent();
  try {
    const sourceDbPath = path.join(parent, "foreign.db");
    const raw = new Database(sourceDbPath);
    try {
      raw.exec(`CREATE TABLE setting_definitions (setting_id TEXT PRIMARY KEY);
        CREATE TABLE setting_values_workspace (setting_id TEXT, updated_by TEXT);`);
    } finally {
      raw.close();
    }
    const targetDbPath = path.join(parent, "target-content.db");
    await assert.rejects(duplicateContentDb({ sourceDbPath, targetDbPath }), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(!(error instanceof InternalError), `expected the raw cause, got ${String(error)}`);
      assert.match(error.message, /namespace/);
      return true;
    });
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
