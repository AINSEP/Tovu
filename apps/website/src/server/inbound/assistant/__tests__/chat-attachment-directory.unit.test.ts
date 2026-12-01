import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { resolveChatAttachmentUploadDirectory } from "../chat-attachment-directory.js";

test("the default environment supplies the attachment override and an explicit environment isolates it", t => {
  const previous = process.env.TOVU_CHAT_ATTACHMENTS_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.TOVU_CHAT_ATTACHMENTS_DIR;
    else process.env.TOVU_CHAT_ATTACHMENTS_DIR = previous;
  });
  process.env.TOVU_CHAT_ATTACHMENTS_DIR = "/staged/by-parent";
  const contentDbPath = path.join(path.sep, "booted", "content.db");
  assert.equal(resolveChatAttachmentUploadDirectory({ contentDbPath }), "/staged/by-parent");
  assert.equal(resolveChatAttachmentUploadDirectory({ contentDbPath }, { env: {} }), path.join(path.sep, "booted", "uploads", "chat-attachments"));
});

test("an explicitly empty attachment directory is preserved instead of selecting the database fallback", () => {
  assert.equal(resolveChatAttachmentUploadDirectory({ contentDbPath: "/booted/content.db" }, { env: { TOVU_CHAT_ATTACHMENTS_DIR: "" } }), "");
});
