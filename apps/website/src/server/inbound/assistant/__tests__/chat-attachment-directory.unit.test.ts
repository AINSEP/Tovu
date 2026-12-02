import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { resolveSiteStoragePaths } from '#src/server/runtime/composition/site-paths';

// w2-214 (A21) removed chat-attachment-directory.ts; resolveSiteStoragePaths is now the one owner of
// the TOVU_CHAT_ATTACHMENTS_DIR override and the site-anchored fallback. Every assertion below drives
// that live owner, anchoring the site folder at the booted content.db's directory as the helper did.
function resolveChatAttachmentUploadDirectory(required: { contentDbPath: string }, optional: { env?: NodeJS.ProcessEnv } = {}): string {
  const siteDir = path.dirname(required.contentDbPath);
  return resolveSiteStoragePaths({ contentDbPath: required.contentDbPath, siteDir, uploadsDir: path.join(siteDir, 'uploads') }, optional).chatAttachmentsDir;
}

test('omitted attachment-directory options read the current process override on every call', () => {
  const saved = process.env.TOVU_CHAT_ATTACHMENTS_DIR;
  try {
    process.env.TOVU_CHAT_ATTACHMENTS_DIR = '/staging/first-chat';
    assert.equal(resolveChatAttachmentUploadDirectory({ contentDbPath: '/sites/booted/content.db' }), '/staging/first-chat');
    process.env.TOVU_CHAT_ATTACHMENTS_DIR = '/staging/second-chat';
    assert.equal(resolveChatAttachmentUploadDirectory({ contentDbPath: '/sites/booted/content.db' }, {}), '/staging/second-chat');
    delete process.env.TOVU_CHAT_ATTACHMENTS_DIR;
    assert.equal(resolveChatAttachmentUploadDirectory({ contentDbPath: '/sites/booted/content.db' }),
      '/sites/booted/uploads/chat-attachments');
  } finally {
    if (saved === undefined) delete process.env.TOVU_CHAT_ATTACHMENTS_DIR;
    else process.env.TOVU_CHAT_ATTACHMENTS_DIR = saved;
  }
});

test('an injected empty environment isolates attachment storage from the process override', () => {
  const saved = process.env.TOVU_CHAT_ATTACHMENTS_DIR;
  try {
    process.env.TOVU_CHAT_ATTACHMENTS_DIR = '/staging/other-site';
    assert.equal(resolveChatAttachmentUploadDirectory({ contentDbPath: '/sites/booted/content.db' }, { env: {} }),
      '/sites/booted/uploads/chat-attachments');
  } finally {
    if (saved === undefined) delete process.env.TOVU_CHAT_ATTACHMENTS_DIR;
    else process.env.TOVU_CHAT_ATTACHMENTS_DIR = saved;
  }
});

test('attachment-directory overrides are preserved verbatim, including an explicitly empty value', () => {
  for (const override of ['', 'relative/chat-staging', '/staging/selected-chat']) {
    assert.equal(resolveChatAttachmentUploadDirectory({ contentDbPath: '/sites/booted/content.db' },
      { env: { TOVU_CHAT_ATTACHMENTS_DIR: override } }), override);
  }
});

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
