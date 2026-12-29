import { randomUUID } from "node:crypto";
import { mkdir, open } from "node:fs/promises";
import path from "node:path";
import type { ChatMessage } from "@jini-ai/chat/core";
import type { Clock } from "@jini-ai/core/primitives";
import {
  createSqliteConversationStore, SQLITE_CONVERSATION_LEDGER_TABLE, SQLITE_CONVERSATION_MIGRATIONS,
  type SqliteConversationDatabase,
} from "@jini-ai/daemon/host/store/sqlite";
import { openNodeSqliteClient, sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import { runMigrations } from "@jini-ai/db/migrate";
import { openSqliteConnection } from "@jini-ai/db/sqlite";
import { desktopJsonFile } from "./durable-json-file.ts";

/** Open the profile's chat database before the first IPC request can use it.
 * The import receipt and chat rows commit together so restart never replays a deleted chat.
 * @complexity O(n) in legacy snapshot size on first import.
 */
export async function openDesktopChatStore(
  { userDataDir, now }: { userDataDir: string; now: Clock["nowMs"] },
  _optional = {},
) {
  await mkdir(userDataDir, { recursive: true, mode: 0o700 });
  const filePath = path.join(userDataDir, "chats.db");
  // Set the file mode before SQLite opens it and before any transcript or WAL bytes exist.
  const file = await open(filePath, "a", 0o600);
  try {
    // The creation mode does not apply to a database left by a previous build.
    if (process.platform !== "win32") await file.chmod(0o600);
  } finally {
    await file.close();
  }
  const database = openSqliteConnection({ filePath, open: ({ filePath }) => openNodeSqliteClient(filePath) });
  const close = () => database.close();
  try {
    const kernel = sqliteKernel<SqliteConversationDatabase>({ source: database });
    await runMigrations(kernel, SQLITE_CONVERSATION_MIGRATIONS, {
      ledgerTable: SQLITE_CONVERSATION_LEDGER_TABLE,
      historyCheck: "ordered-prefix",
    });
    const store = await createSqliteConversationStore<ChatMessage>({ kernel, now, newId: () => randomUUID() });
    const legacyFile = desktopJsonFile({ filePath: path.join(userDataDir, "desktop-chat-conversations.json") });
    await store.importLegacySnapshot({ sourceId: "desktop-conversations", readSnapshot: legacyFile.read });
    return { store, close };
  } catch (error) {
    close();
    throw error;
  }
}
