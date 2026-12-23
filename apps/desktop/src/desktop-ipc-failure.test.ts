import assert from "node:assert/strict";
import test from "node:test";
import { unwrapDesktopIpcReply } from "./contracts/desktop-ipc-failure.ts";
import { RecordedDesktopIpcError, recordDesktopIpcFailure } from "./desktop-ipc-failure.ts";

test("a missing reporter keeps the IPC guidance without offering a fake reference", () => {
  const value = recordDesktopIpcFailure({ error: new Error("private"), operation: "desktop.chat.stop", code: "CHAT_STOP_FAILED" });
  assert.throws(() => unwrapDesktopIpcReply({ value }), { message: "Could not stop the reply. It may still be running. Press Stop again; if it keeps running, stop the website in Projects." });
});

test("a recorded IPC failure still shows its incident reference", () => {
  const errorId = "ERR-1234-5678-9ABC-DEF0";
  const error = new RecordedDesktopIpcError({ errorId });
  const value = recordDesktopIpcFailure({ error, operation: "desktop.chat.stop", code: "CHAT_STOP_FAILED" });
  assert.throws(() => unwrapDesktopIpcReply({ value }), { message: `Could not stop the reply. It may still be running. Press Stop again; if it keeps running, stop the website in Projects. Reference ${errorId}.` });
});
