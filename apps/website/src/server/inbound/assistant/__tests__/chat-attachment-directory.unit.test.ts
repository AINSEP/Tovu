import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { resolveChatAttachmentUploadDirectory } from '../chat-attachment-directory.js';

test('attachment directories read the current process default while an injected environment takes precedence', () => {
  const originalEnv = process.env;
  const required = { contentDbPath: path.join(path.sep, 'srv', 'attachment-site', 'content.db') };
  const fallback = path.join(path.sep, 'srv', 'attachment-site', 'uploads', 'chat-attachments');
  try {
    // Synchronous calls keep the temporary environment inside this test's stack.
    process.env = { ...originalEnv, TOVU_CHAT_ATTACHMENTS_DIR: 'process-staging' };
    assert.equal(resolveChatAttachmentUploadDirectory(required), 'process-staging');
    assert.equal(resolveChatAttachmentUploadDirectory(required, {}), 'process-staging');
    assert.equal(resolveChatAttachmentUploadDirectory(required, { env: {} }), fallback);
    delete process.env.TOVU_CHAT_ATTACHMENTS_DIR;
    assert.equal(resolveChatAttachmentUploadDirectory(required), fallback);
  } finally {
    process.env = originalEnv;
  }
});

test('explicit relative and empty attachment directory overrides are preserved verbatim', () => {
  for (const override of ['relative/staging', '']) {
    assert.equal(resolveChatAttachmentUploadDirectory({ contentDbPath: '/elsewhere/content.db' },
      { env: { TOVU_CHAT_ATTACHMENTS_DIR: override } }), override);
  }
});
