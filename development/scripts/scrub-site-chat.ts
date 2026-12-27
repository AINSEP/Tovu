/**
 * Preview an existing SQLite chat database with --db FILE.
 * Add --backup-dir DIRECTORY to apply. Each apply keeps a private pre-change
 * snapshot in that directory. Use one invocation per database.
 */
import { mkdtempSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { redactUserText } from "@jini-ai/chat/core";
import { applyEdits, findNodeAtLocation, parseTree, type Edit, type Node, type ParseError } from "jsonc-parser";
import { openNativeSqlite, sqliteQuickCheckPasses, type NativeSqliteDatabase } from "../../apps/website/src/platform/db/kernel/drivers/sqlite.js";

function redact(text: string): string {
  const result = redactUserText({ text });
  return result.secretRedacted ? result.text : text;
}

function errorFields(event: Node, failed: boolean): string[] {
  const kind: unknown = findNodeAtLocation(event, ["kind"])?.value;
  // Failed tool calls can be followed by a successful retry in the same saved turn.
  if (kind === "tool_result" && findNodeAtLocation(event, ["isError"])?.value === true) return ["content"];
  // Legacy raw output has no stream marker. Only treat it as diagnostic on failed turns.
  if (failed && kind === "raw") return ["line"];
  if (failed && kind === "status") return ["label", "detail"];
  return [];
}

function eventEdits(event: Node, failed: boolean): Edit[] {
  const edits: Edit[] = [];
  for (const field of errorFields(event, failed)) {
    const node = findNodeAtLocation(event, [field]);
    // An absent or structured value is outside the saved text fields.
    if (node?.type !== "string") continue;
    const text = node.value as string;
    const cleaned = redact(text);
    if (text !== cleaned) edits.push({ offset: node.offset, length: node.length, content: JSON.stringify(cleaned) });
  }
  return edits;
}

function scrubEvents(events: string, failed: boolean): string {
  const errors: ParseError[] = [];
  const tree = parseTree(events, errors, { disallowComments: true });
  // Refuse a partial scrub if a saved row cannot be read as the expected event array.
  if (errors.length || tree?.type !== "array") throw new Error("Invalid saved chat events");
  return applyEdits(events, (tree.children ?? []).flatMap(event => eventEdits(event, failed)));
}

interface TextRow {
  id: string;
  text: string;
  run_status?: string | null;
}

interface ScrubQuery {
  select: string;
  update: string;
  clean(row: TextRow): string;
}

const titles: ScrubQuery = {
  select: "SELECT id, title AS text FROM ai_chats WHERE title IS NOT NULL",
  update: "UPDATE ai_chats SET title = ? WHERE id = ?",
  clean: row => redact(row.text),
};

const errors: ScrubQuery = {
  select: "SELECT id, events_json AS text, run_status FROM ai_chat_messages WHERE role = 'assistant' AND events_json IS NOT NULL",
  update: "UPDATE ai_chat_messages SET events_json = ? WHERE id = ?",
  clean: row => scrubEvents(row.text, row.run_status === "failed" || row.run_status === "canceled"),
};

function scrubRows(db: NativeSqliteDatabase, query: ScrubQuery, apply: boolean): number {
  // Page by primary key so even long histories fit in memory and each cursor closes before edits.
  const select = db.prepare<[string | null, string | null], TextRow>(
    `${query.select} AND (? IS NULL OR id > ?) ORDER BY id LIMIT 200`,
  );
  const update = db.prepare<[string, string]>(query.update);
  let after: string | null = null;
  let changed = 0;
  for (;;) {
    const rows: TextRow[] = select.all(after, after);
    const last = rows.at(-1);
    if (!last) return changed;
    for (const row of rows) {
      const cleaned = query.clean(row);
      if (cleaned === row.text) continue;
      if (apply) update.run(cleaned, row.id);
      changed++;
    }
    after = last.id;
  }
}

async function backupChatDb(filePath: string, directory: string): Promise<void> {
  const destination = join(mkdtempSync(join(realpathSync(directory), "chat-scrub-")), "chat.db");
  // A second connection can read the snapshot while the caller holds the write reservation.
  const source = openNativeSqlite(filePath, { readonly: true, fileMustExist: true });
  try {
    await source.backup(destination);
  } finally {
    source.close();
  }
  const snapshot = openNativeSqlite(destination, { readonly: true, fileMustExist: true });
  try {
    if (!sqliteQuickCheckPasses({ db: snapshot })) throw new Error("Invalid backup");
  } finally {
    snapshot.close();
  }
}

export async function scrubSiteChat(
  { filePath }: { filePath: string },
  { backupDirectory }: { backupDirectory?: string } = {},
): Promise<{ titles: number; errorRows: number }> {
  const apply = backupDirectory !== undefined;
  const source = realpathSync(filePath);
  const db = openNativeSqlite(source, { readonly: !apply, fileMustExist: true });
  try {
    // Reserve writes before taking the snapshot, and keep both columns in one transaction.
    db.exec(apply ? "BEGIN IMMEDIATE" : "BEGIN");
    if (apply) await backupChatDb(source, backupDirectory);
    const counts = { titles: scrubRows(db, titles, apply), errorRows: scrubRows(db, errors, apply) };
    db.exec("COMMIT");
    return counts;
  } finally {
    // Closing rolls back an incomplete transaction, including a scrub that fails mid-history.
    db.close();
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { db: { type: "string" }, "backup-dir": { type: "string" } } });
  if (!values.db) throw new Error("Missing database argument");
  const counts = await scrubSiteChat({ filePath: values.db }, { backupDirectory: values["backup-dir"] });
  console.log(JSON.stringify(counts));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Data and database errors may include stored text. Keep process output free of those details.
  main().catch(() => {
    console.error("Chat scrub failed. Supply an existing SQLite chat database with --db and an existing backup directory to apply with --backup-dir.");
    process.exitCode = 1;
  });
}
