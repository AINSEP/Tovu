import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openDesktopChatStore } from "./desktop-chat-store.ts";

test("reopening the private transcript database preserves edits and deletions and repairs older permissions", async (t) => {
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "desktop-chat-storage-"));
  t.after(() => rm(userDataDir, { recursive: true, force: true }));
  const legacyPath = path.join(userDataDir, "desktop-chat-conversations.json");
  const message = { id: "message", role: "user", content: "Original message" };
  const snapshot = JSON.stringify({
    conversations: [
      { id: "existing", title: "Original title", createdAt: 1, updatedAt: 2, messages: [message] },
      { id: "removed", title: null, createdAt: 3, updatedAt: 4, messages: [] },
    ],
    toolGaps: [],
  });
  await writeFile(legacyPath, snapshot);
  const first = await openDesktopChatStore({ userDataDir, now: () => 5 });
  try {
    if (process.platform !== "win32") {
      assert.equal((await stat(path.join(userDataDir, "chats.db"))).mode & 0o077, 0);
    }
    // The published opener must retain WAL while the profile database is in use.
    const reader = new DatabaseSync(path.join(userDataDir, "chats.db"), { readOnly: true });
    try {
      assert.equal(reader.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
    } finally {
      reader.close();
    }
    assert.deepEqual(await first.store.loadMessages({ conversationId: "existing" }), [message]);
    await first.store.rename({ id: "existing", title: "Edited title" });
    await first.store.remove({ id: "removed" });
  } finally {
    first.close();
  }

  const databasePath = path.join(userDataDir, "chats.db");
  // Older app builds let SQLite create this file with the user's ordinary umask.
  if (process.platform !== "win32") await chmod(databasePath, 0o644);
  const second = await openDesktopChatStore({ userDataDir, now: () => 6 });
  try {
    if (process.platform !== "win32") assert.equal((await stat(databasePath)).mode & 0o077, 0);
    assert.deepEqual(await second.store.list({}), [
      { id: "existing", title: "Edited title", createdAt: 1, updatedAt: 5, messageCount: 1 },
    ]);
    assert.deepEqual(await second.store.loadMessages({ conversationId: "existing" }), [message]);
    assert.equal(await readFile(legacyPath, "utf8"), snapshot);
  } finally {
    second.close();
  }
});

test("a malformed legacy snapshot is kept and a later valid snapshot can be imported", async (t) => {
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), "desktop-chat-storage-"));
  t.after(() => rm(userDataDir, { recursive: true, force: true }));
  const legacyPath = path.join(userDataDir, "desktop-chat-conversations.json");
  await writeFile(legacyPath, "{");
  await assert.rejects(openDesktopChatStore({ userDataDir, now: () => 5 }), /Legacy conversation data is unreadable/);
  assert.equal(await readFile(legacyPath, "utf8"), "{");

  await writeFile(legacyPath, '{"conversations":[],"toolGaps":[]}');
  const { store, close } = await openDesktopChatStore({ userDataDir, now: () => 6 });
  try {
    assert.deepEqual(await store.list({}), []);
  } finally {
    close();
  }
});
