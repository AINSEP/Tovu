import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveChatAttachmentUploadDirectory } from '../chat-attachment-directory.js';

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
