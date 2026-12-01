import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import Database from "better-sqlite3";

import { openContentDb, openContentDbReadOnly } from "../../../apps/website/src/platform/db/sqlite/content-db.js";
import { openChatDb } from "../../../apps/website/src/platform/db/sqlite/chat-db.js";
import { workspaces } from "../../../apps/website/src/platform/db/schema.sqlite.js";
import { missingDbPathMessage } from "../backfill-db-path.js";
import { readChatSplitPlan, reportDryRun, applyChatSplit, resolveChatDbPath } from "../split-chat-data-into-chat-db.js";

/**
 * @file Real-database-state proof for `split-chat-data-into-chat-db.ts`. Every assertion below
 * reads a real SQLite file through an INDEPENDENT connection from the one the code under test
 * used — never the script's own log output — per this task's own instruction: three tests in this
 * repo passed all afternoon while every dry run migrated a live database, precisely because they
 * only checked logs. This is that exact bug class, guarded against directly.
 *
 * Covers the "transfer workflow" adversarial cases named for this task: retry duplication (apply
 * twice), a partial-invalid-batch/conflicting-row case (a pre-existing destination row with
 * different content under the same primary key), and the untouched-sibling-table case (a real
 * content table must survive both a dry run and an apply unchanged).
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPT = path.join("development", "scripts", "split-chat-data-into-chat-db.ts");

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Seeds a fresh content.db with one workspace (the "must survive untouched" content row) and one
 *  conversation carrying a message and an agent-session row across all three chat tables.
 *
 *  `openContentDb` (`fix(db): drop empty legacy chat tables from content.db on open`, 5a189cb2a)
 *  now drops `ai_chats`/`ai_chat_messages`/`assistant_agent_sessions` the moment they're empty —
 *  i.e. immediately, for any freshly created content.db — so by the time this function would
 *  `INSERT` into them they no longer exist. Reopen the same file through `openChatDb` first (byte-
 *  identical DDL to migrations 0023/0051, per that commit's own fixture fix for
 *  `duplicate-content-db.integration.test.ts`/`duplicate-site.integration.test.ts`) to recreate the
 *  three tables before seeding rows, modeling a PRE-split install whose content.db still carries
 *  real chat rows. */
function seedContentDbFixture(dbPath: string): void {
  const db = openContentDb({ filePath: dbPath });
  db.insert(workspaces).values({ id: "ws-1", name: "Workspace One", slug: "workspace-one", createdAt: "2026-09-01T00:00:00.000Z" }).run();
  db.$client.close();

  const raw = openChatDb({ filePath: dbPath });
  raw
    .prepare(
      `INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, title, title_source, created_at, updated_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run("conv-1", "ws-1", "user", "user-1", "First chat", "fallback", 1, 1, null);
  raw
    .prepare(
      `INSERT INTO ai_chat_messages
         (id, conversation_id, role, content, agent_id, agent_name, events_json, attachments_json, run_id, run_status, position, created_at, started_at, ended_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run("msg-1", "conv-1", "assistant", "hello", "agent-1", "Test Agent", '[{"type":"text","text":"event sentinel"}]', '[{"id":"attachment-1"}]', "run-1", "succeeded", 0, 1, 2, 3);
  raw
    .prepare(`INSERT INTO assistant_agent_sessions (conversation_id, agent_id, session_id, updated_at) VALUES (?, ?, ?, ?)`)
    .run("conv-1", "agent-1", "session-1", 1);
  raw.close();
}

/** Row counts across all three chat tables, via a fresh independent connection. */
function chatRowCounts(dbPath: string): { chats: number; messages: number; sessions: number } {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const count = (table: string) => (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    return { chats: count("ai_chats"), messages: count("ai_chat_messages"), sessions: count("assistant_agent_sessions") };
  } finally {
    db.close();
  }
}

function chatRows(dbPath: string) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return Object.fromEntries(["ai_chats", "ai_chat_messages", "assistant_agent_sessions"].map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
  } finally { db.close(); }
}

function workspaceRow(dbPath: string): { id: string; name: string } | undefined {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return db.prepare(`SELECT id, name FROM workspaces WHERE id = 'ws-1'`).get() as { id: string; name: string } | undefined;
  } finally {
    db.close();
  }
}

test("reportDryRun: reports the exact seeded counts, and touches neither content.db nor chat.db", () => {
  const dir = tmpDir("chat-split-dryrun-");
  try {
    const contentDbPath = path.join(dir, "content.db");
    const chatDbPath = path.join(dir, "chat.db");
    seedContentDbFixture(contentDbPath);
    const beforeCounts = chatRowCounts(contentDbPath);

    const readOnly = openContentDbReadOnly({ filePath: contentDbPath });
    const messages: string[] = [];
    const plan = reportDryRun(readOnly.$client, (m) => messages.push(m));
    readOnly.$client.close();

    assert.equal(plan.totalRows, 3, "1 chat + 1 message + 1 session");
    assert.equal(plan.perTable.get("ai_chats")?.count, 1);
    assert.equal(plan.perTable.get("ai_chat_messages")?.count, 1);
    assert.equal(plan.perTable.get("assistant_agent_sessions")?.count, 1);
    assert.ok(messages.some((m) => m.includes("DRY RUN")), "must announce itself as a dry run");
    for (const [table, snapshot] of plan.perTable) {
      assert.ok(messages.includes(`  ${table}: 1 row(s) would be copied to chat.db and then deleted from content.db (key checksum=${snapshot.keyChecksum})`));
    }
    assert.ok(messages.includes("DRY RUN total: 3 row(s) across all 3 tables. Re-run with --apply to write. Back up content.db first."));

    assert.deepEqual(chatRowCounts(contentDbPath), beforeCounts, "dry run must not change content.db's row counts");
    assert.equal(fs.existsSync(chatDbPath), false, "dry run must never open or create chat.db");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("applyChatSplit: copies all 3 tables into chat.db, empties them in content.db, and leaves a sibling content table untouched", () => {
  const dir = tmpDir("chat-split-apply-");
  try {
    const contentDbPath = path.join(dir, "content.db");
    const chatDbPath = path.join(dir, "chat.db");
    seedContentDbFixture(contentDbPath);

    const beforeRows = chatRows(contentDbPath);
    const contentDb = openContentDb({ filePath: contentDbPath });
    const chatDb = openChatDb({ filePath: chatDbPath });
    const result = applyChatSplit({ contentDb: contentDb.$client, chatDb, log: () => {} });
    chatDb.close();
    contentDb.$client.close();

    assert.equal(result.migrated, 3);
    assert.deepEqual(
      result.perTable.map((t) => [t.table, t.sourceCount, t.deleted]),
      [
        ["ai_chats", 1, 1],
        ["ai_chat_messages", 1, 1],
        ["assistant_agent_sessions", 1, 1],
      ]
    );

    assert.deepEqual(chatRows(chatDbPath), beforeRows, "all message metadata and complete rows must survive the copy");
    assert.deepEqual(chatRowCounts(chatDbPath), { chats: 1, messages: 1, sessions: 1 }, "chat.db must now hold the moved rows");
    assert.deepEqual(chatRowCounts(contentDbPath), { chats: 0, messages: 0, sessions: 0 }, "content.db's chat tables must now be empty");
    assert.deepEqual(workspaceRow(contentDbPath), { id: "ws-1", name: "Workspace One" }, "a real content table must survive untouched");

    const moved = new Database(chatDbPath, { readonly: true, fileMustExist: true });
    try {
      const chat = moved.prepare(`SELECT title FROM ai_chats WHERE id = 'conv-1'`).get() as { title: string };
      assert.equal(chat.title, "First chat", "row content, not just its existence, must be preserved");
    } finally {
      moved.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("applyChatSplit: re-running after a full migration is a no-op — reports nothing to migrate, does not duplicate rows", () => {
  const dir = tmpDir("chat-split-rerun-");
  try {
    const contentDbPath = path.join(dir, "content.db");
    const chatDbPath = path.join(dir, "chat.db");
    seedContentDbFixture(contentDbPath);

    const contentDb1 = openContentDb({ filePath: contentDbPath });
    const chatDb1 = openChatDb({ filePath: chatDbPath });
    applyChatSplit({ contentDb: contentDb1.$client, chatDb: chatDb1, log: () => {} });
    chatDb1.close();
    contentDb1.$client.close();

    const contentDb2 = openContentDb({ filePath: contentDbPath });
    const chatDb2 = openChatDb({ filePath: chatDbPath });
    const secondRun = applyChatSplit({ contentDb: contentDb2.$client, chatDb: chatDb2, log: () => {} });
    chatDb2.close();
    contentDb2.$client.close();

    assert.equal(secondRun.migrated, 0, "content.db already has zero chat rows to move");
    assert.deepEqual(chatRowCounts(chatDbPath), { chats: 1, messages: 1, sessions: 1 }, "no duplicate rows in chat.db");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("applyChatSplit: a conflicting pre-existing destination row aborts the ENTIRE run and deletes nothing from content.db", () => {
  const dir = tmpDir("chat-split-conflict-");
  try {
    const contentDbPath = path.join(dir, "content.db");
    const chatDbPath = path.join(dir, "chat.db");
    seedContentDbFixture(contentDbPath);

    // Pre-seed chat.db with a DIFFERENT row under the SAME primary key ("conv-1") — simulating a
    // prior manual edit or an unrelated write that now conflicts with what content.db holds.
    const chatDbPre = openChatDb({ filePath: chatDbPath });
    chatDbPre
      .prepare(
        `INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, title, title_source, created_at, updated_at, expires_at)
         VALUES ('conv-1', 'ws-1', 'user', 'user-1', 'DIFFERENT TITLE', 'fallback', 1, 1, NULL)`
      )
      .run();
    chatDbPre.close();

    const contentDb = openContentDb({ filePath: contentDbPath });
    const chatDb = openChatDb({ filePath: chatDbPath });
    assert.throws(
      () => applyChatSplit({ contentDb: contentDb.$client, chatDb, log: () => {} }),
      /verification failed/,
      "a content mismatch must abort the run with a loud error"
    );
    chatDb.close();
    contentDb.$client.close();

    assert.deepEqual(
      chatRowCounts(contentDbPath),
      { chats: 1, messages: 1, sessions: 1 },
      "content.db must be COMPLETELY untouched when verification fails — no partial delete"
    );
    const surviving = new Database(chatDbPath, { readonly: true, fileMustExist: true });
    try {
      const row = surviving.prepare(`SELECT title FROM ai_chats WHERE id = 'conv-1'`).get() as { title: string };
      assert.equal(row.title, "DIFFERENT TITLE", "the pre-existing conflicting row must be left exactly as it was, not overwritten");
    } finally {
      surviving.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("readChatSplitPlan: an empty content.db (no chat rows) reports zero across all 3 tables", () => {
  const dir = tmpDir("chat-split-empty-");
  try {
    const contentDbPath = path.join(dir, "content.db");
    const db = openContentDb({ filePath: contentDbPath });
    const plan = readChatSplitPlan(db.$client);
    db.$client.close();

    assert.equal(plan.totalRows, 0);
    for (const table of ["ai_chats", "ai_chat_messages", "assistant_agent_sessions"]) {
      assert.equal(plan.perTable.get(table)?.count, 0);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: dry run then --apply against the real script binary, verified via independent connections (not log text)", () => {
  const dir = tmpDir("chat-split-cli-");
  try {
    const contentDbPath = path.join(dir, "content.db");
    const chatDbPath = path.join(dir, "chat.db");
    seedContentDbFixture(contentDbPath);

    execFileSync("node", ["--import", "tsx", SCRIPT, "--db", contentDbPath], { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(fs.existsSync(chatDbPath), false, "CLI dry run must not create chat.db");
    assert.deepEqual(chatRowCounts(contentDbPath), { chats: 1, messages: 1, sessions: 1 }, "CLI dry run must not change content.db");

    execFileSync("node", ["--import", "tsx", SCRIPT, "--db", contentDbPath, "--apply"], { cwd: REPO_ROOT, encoding: "utf8" });
    assert.deepEqual(chatRowCounts(chatDbPath), { chats: 1, messages: 1, sessions: 1 }, "CLI --apply must populate chat.db");
    assert.deepEqual(chatRowCounts(contentDbPath), { chats: 0, messages: 0, sessions: 0 }, "CLI --apply must empty content.db's chat tables");
    assert.deepEqual(workspaceRow(contentDbPath), { id: "ws-1", name: "Workspace One" }, "CLI --apply must not touch a real content table");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: --db pointing at a nonexistent file errors loudly instead of creating an empty database", () => {
  const dir = tmpDir("chat-split-missing-");
  try {
    const missingPath = path.join(dir, "does-not-exist.db");
    for (const extra of [[], ["--apply"]]) {
      assert.throws(
        () => execFileSync("node", ["--import", "tsx", SCRIPT, "--db", missingPath, ...extra], { cwd: REPO_ROOT, encoding: "utf8", stdio: "pipe" }),
        (error: unknown) => {
          const failure = error as { status: number; stderr: string };
          assert.notEqual(failure.status, 0);
          assert.ok(failure.stderr.includes(missingDbPathMessage(path.resolve(missingPath))));
          return true;
        }
      );
      assert.equal(fs.existsSync(missingPath), false);
    }
    assert.equal(fs.existsSync(missingPath), false, "a mistyped --db must never be silently created");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The same-file guard (SEC/D-08). Every case below points BOTH databases at one physical file, in a
 * different way, and asserts the seeded rows are still there afterwards.
 *
 * Without the guard this is silent, total data loss and the script reports success: `openChatDb`'s
 * DDL is all `CREATE TABLE IF NOT EXISTS`, so it opens content.db without complaint; every
 * `INSERT OR IGNORE` then no-ops against the rows already there; verification reads those same rows
 * back and finds them byte-identical, which is exactly the "copy landed" signal it is looking for;
 * and the delete pass — trusting that verification — removes every chat row from the only file that
 * ever held them. Measured before the fix: 1/1/1 rows in, 0/0/0 rows out, exit code 0.
 */
function runCli(args: readonly string[]): { failed: boolean; output: string } {
  try {
    return { failed: false, output: execFileSync("node", ["--import", "tsx", SCRIPT, ...args], { cwd: REPO_ROOT, encoding: "utf8" }) };
  } catch (error) {
    const spawned = error as { stdout?: string; stderr?: string };
    return { failed: true, output: `${spawned.stdout ?? ""}${spawned.stderr ?? ""}` };
  }
}

for (const args of [[], ["--db"]]) {
  test(`CLI: an absent database argument (${JSON.stringify(args)}) is refused before opening a database`, () => {
    const result = runCli(args);
    assert.equal(result.failed, true);
    assert.match(result.output, /split-chat-data-into-chat-db: --db <path\/to\/content\.db> is required\./);
    assert.doesNotMatch(result.output, /DRY RUN|BACK UP|Done:/);
  });
}

test("resolveChatDbPath preserves a distinct destination whose parent does not exist without creating it", t => {
  const dir = tmpDir("chat-split-path-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "content.db");
  fs.writeFileSync(source, "source sentinel");
  const destination = path.join(dir, "missing", "nested", "chat.db");
  assert.equal(resolveChatDbPath(source, destination), destination);
  assert.equal(fs.existsSync(path.join(dir, "missing")), false);
  assert.equal(fs.readFileSync(source, "utf8"), "source sentinel");
});

test("resolveChatDbPath detects one missing file reached through a symlinked parent directory", t => {
  const dir = fs.realpathSync(tmpDir("chat-split-parent-link-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const actual = path.join(dir, "actual"), alias = path.join(dir, "alias");
  fs.mkdirSync(actual);
  fs.symlinkSync(actual, alias, "dir");
  const source = path.join(actual, "content.db");
  assert.throws(() => resolveChatDbPath(source, path.join(alias, "content.db")), {
    message: `split-chat-data-into-chat-db: --db and --chat-db resolve to the same file (${source}) — refusing to run. ` +
      "Copying a database onto itself verifies clean (every row is already \"there\") and then deletes every " +
      "chat row from the only file holding them. Point --chat-db at a DIFFERENT path.",
  });
  assert.deepEqual(fs.readdirSync(actual), []);
});

/** Asserts the run was refused AND — the load-bearing half — that the chat rows survived it. */
function assertRefusedWithRowsIntact(contentDbPath: string, result: { failed: boolean; output: string }, label: string): void {
  assert.deepEqual(
    chatRowCounts(contentDbPath),
    { chats: 1, messages: 1, sessions: 1 },
    `${label}: the chat rows must survive — a database copied onto itself and then deleted from is total data loss`
  );
  assert.ok(result.failed, `${label}: the run must exit non-zero rather than reporting success`);
  assert.match(result.output, /the same file/, `${label}: the refusal must name the reason`);
}

test("CLI: --chat-db pointing at the SAME path as --db is refused, and deletes nothing", () => {
  const dir = tmpDir("chat-split-samefile-");
  try {
    const contentDbPath = path.join(dir, "content.db");
    seedContentDbFixture(contentDbPath);
    assertRefusedWithRowsIntact(
      contentDbPath,
      runCli(["--db", contentDbPath, "--chat-db", contentDbPath, "--apply"]),
      "identical path"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: --db named chat.db collides with the DEFAULT --chat-db and is refused, and deletes nothing", () => {
  // No `--chat-db` at all here: the default is `<dirname of --db>/chat.db`, so a content database
  // that simply happens to be named `chat.db` aims both handles at one file with no operator
  // mistake visible anywhere on the command line.
  const dir = tmpDir("chat-split-defaultcollide-");
  try {
    const contentDbPath = path.join(dir, "chat.db");
    seedContentDbFixture(contentDbPath);
    assertRefusedWithRowsIntact(contentDbPath, runCli(["--db", contentDbPath, "--apply"]), "default collision");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: a --chat-db SYMLINK to content.db is refused, and deletes nothing", () => {
  // The case a plain string comparison of the two resolved paths cannot see: two different names
  // for one inode. The guard canonicalizes through `fs.realpathSync`, which is what closes it.
  const dir = tmpDir("chat-split-symlink-");
  try {
    const contentDbPath = path.join(dir, "content.db");
    const linkPath = path.join(dir, "chat.db");
    seedContentDbFixture(contentDbPath);
    fs.symlinkSync(contentDbPath, linkPath);
    assertRefusedWithRowsIntact(contentDbPath, runCli(["--db", contentDbPath, "--chat-db", linkPath, "--apply"]), "symlink");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: the same-file refusal happens on a DRY RUN too, before anything is reported", () => {
  // Fail fast rather than print a plan that `--apply` would carry out destructively: a dry run that
  // says "3 rows would be copied" about an invocation that can only ever destroy them is worse than
  // no answer at all.
  const dir = tmpDir("chat-split-samefile-dryrun-");
  try {
    const contentDbPath = path.join(dir, "content.db");
    seedContentDbFixture(contentDbPath);
    const result = runCli(["--db", contentDbPath, "--chat-db", contentDbPath]);
    assert.ok(result.failed, "a dry run pointed at one file twice must be refused, not reported on");
    assert.match(result.output, /the same file/);
    assert.doesNotMatch(result.output, /DRY RUN/, "no plan may be printed for an invocation that cannot be applied");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("applyChatSplit: rows arriving after the snapshot survive in content.db", (t) => {
  const dir = tmpDir("chat-split-late-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const contentPath = path.join(dir, "content.db");
  const chatPath = path.join(dir, "chat.db");
  seedContentDbFixture(contentPath);
  const source = new Database(contentPath);
  const destination = openChatDb({ filePath: chatPath });
  t.after(() => { destination.close(); source.close(); });
  let arrived = false;
  destination.function("arrive_after_snapshot", () => {
    arrived = true;
    source.exec(`INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, title, title_source, created_at, updated_at) VALUES ('conv-late', 'ws-1', 'user', 'user-1', 'Late chat', 'fallback', 2, 2);
      INSERT INTO ai_chat_messages (id, conversation_id, role, content, position, created_at) VALUES ('msg-late', 'conv-late', 'user', 'Do not lose me', 0, 2);`);
    return 1;
  });
  destination.exec("CREATE TEMP TRIGGER late_arrival BEFORE INSERT ON ai_chats BEGIN SELECT arrive_after_snapshot(); END;");
  assert.equal(applyChatSplit({ contentDb: source, chatDb: destination, log: () => {} }).migrated, 3);
  assert.equal(arrived, true);
  assert.deepEqual(chatRowCounts(contentPath), { chats: 1, messages: 1, sessions: 0 });
  assert.deepEqual(chatRowCounts(chatPath), { chats: 1, messages: 1, sessions: 1 });
  const rows = chatRows(contentPath);
  assert.equal((rows.ai_chat_messages[0] as { content: string }).content, "Do not lose me");
});

test("applyChatSplit: matching destination rows from an interrupted run are verified and not duplicated", (t) => {
  const dir = tmpDir("chat-split-interrupted-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const contentPath = path.join(dir, "content.db");
  const chatPath = path.join(dir, "chat.db");
  seedContentDbFixture(contentPath);
  const before = chatRows(contentPath);
  const source = new Database(contentPath);
  const destination = openChatDb({ filePath: chatPath });
  t.after(() => { destination.close(); source.close(); });
  for (const [table, rows] of Object.entries(before)) {
    for (const row of rows as Array<Record<string, unknown>>) {
      const columns = Object.keys(row);
      destination.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`).run(...Object.values(row));
    }
  }
  assert.equal(applyChatSplit({ contentDb: source, chatDb: destination, log: () => {} }).migrated, 3);
  assert.deepEqual(chatRows(chatPath), before);
  assert.deepEqual(chatRowCounts(contentPath), { chats: 0, messages: 0, sessions: 0 });
});

for (const failure of ["missing-destination", "mid-copy", "mid-delete"]) {
  test(`applyChatSplit: ${failure} refuses unsafe deletion and rolls back its transaction`, (t) => {
    const dir = tmpDir("chat-split-failure-");
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const contentPath = path.join(dir, "content.db");
    const chatPath = path.join(dir, "chat.db");
    seedContentDbFixture(contentPath);
    const before = chatRows(contentPath);
    const source = new Database(contentPath);
    const destination = openChatDb({ filePath: chatPath });
    t.after(() => { destination.close(); source.close(); });
    if (failure === "missing-destination") {
      destination.exec("CREATE TRIGGER skip_message BEFORE INSERT ON ai_chat_messages BEGIN SELECT RAISE(IGNORE); END;");
    } else if (failure === "mid-copy") {
      destination.exec("CREATE TRIGGER fail_copy BEFORE INSERT ON ai_chat_messages BEGIN SELECT RAISE(ABORT, 'copy failure'); END;");
    } else {
      source.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON ai_chats BEGIN SELECT RAISE(ABORT, 'delete failure'); END;");
    }
    assert.throws(() => applyChatSplit({ contentDb: source, chatDb: destination, log: () => {} }), failure === "missing-destination" ? /verification failed/ : failure === "mid-copy" ? /copy failure/ : /delete failure/);
    assert.deepEqual(chatRows(contentPath), before, "all source rows survive an unsuccessful delete");
    if (failure === "mid-copy") assert.deepEqual(chatRowCounts(chatPath), { chats: 0, messages: 0, sessions: 0 });
    if (failure === "mid-delete") assert.deepEqual(chatRows(chatPath), before, "the verified copy remains recoverable");
  });
}

test("CLI: a dry run with pending schema migrations preserves the schema, journal and bytes", (t) => {
  const dir = tmpDir("chat-split-pending-schema-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const contentPath = path.join(dir, "content.db");
  const raw = new Database(contentPath);
  raw.exec("CREATE TABLE authored (id TEXT PRIMARY KEY, body TEXT); INSERT INTO authored VALUES ('sentinel', 'keep this'); CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC);");
  raw.close();
  const before = fs.readFileSync(contentPath);
  execFileSync("node", ["--import", "tsx", SCRIPT, "--db", contentPath], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.deepEqual(fs.readFileSync(contentPath), before);
  assert.equal(fs.existsSync(path.join(dir, "chat.db")), false);
  const witness = new Database(contentPath, { readonly: true });
  try {
    assert.deepEqual(witness.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all(), [{ name: "__drizzle_migrations" }, { name: "authored" }]);
    assert.deepEqual(witness.prepare("SELECT * FROM __drizzle_migrations").all(), []);
    assert.deepEqual(witness.prepare("SELECT * FROM authored").all(), [{ id: "sentinel", body: "keep this" }]);
  } finally { witness.close(); }
});
