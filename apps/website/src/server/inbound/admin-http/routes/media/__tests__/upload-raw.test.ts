import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';

import { dispatchHttpRequest, dispatchJsonRequest } from '#src/server/__tests__/helpers/in-process-http';
import { startTestServer } from '#src/server/__tests__/helpers/http-test-server';
import { BASE, fixture } from '#src/server/__tests__/helpers/admin-route-failures';
import { registerAdminMediaUploadRoute } from '#src/server/runtime/composition/modules/media';
import { forbiddenBody, PNG_BASE64 } from './media-route-harness.js';

/**
 * @file The media upload's raw `application/octet-stream` form, next to the JSON one: a whole file
 * used to arrive as a base64 string inside JSON, so a 40 MiB file held its JSON text, its parsed
 * string and the decoded bytes at once. These tests prove the raw body reaches the same pipeline
 * unchanged and one file's heap growth stays below 2x its size.
 */

const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64');
const RAW = { 'content-type': 'application/octet-stream' };
type Uploaded = { media: { id: string; kind: string; contentType: string; byteSize: number | null; sha256: string } };

const storedBytes = async (deps: Awaited<ReturnType<typeof fixture>>['deps'], sha256: string): Promise<Buffer> => {
  const blob = await deps.assetBlobRepo.findByHash({ workspaceId: deps.workspaceId, sha256 });
  assert.ok(blob);
  return Buffer.from(await deps.blobStore.get({ storageKey: blob.storageKey }));
};

test('media upload: a raw octet-stream body is stored unchanged, named by the query', async () => {
  const { app, deps } = fixture(registerAdminMediaUploadRoute);
  const result = await dispatchHttpRequest({
    app, method: 'POST', url: `${BASE}/media?filename=pixel.png&contentType=image/png`, body: PNG_BYTES, headers: RAW,
  });
  assert.equal(result.status, 201);
  const { media } = JSON.parse(result.body) as Uploaded;
  assert.deepEqual({ kind: media.kind, contentType: media.contentType, byteSize: media.byteSize }, { kind: 'media', contentType: 'image/png', byteSize: PNG_BYTES.byteLength });
  assert.deepEqual(await storedBytes(deps, media.sha256), PNG_BYTES);
});

test('media upload: x-media-* headers name a raw octet-stream upload', async (t) => {
  const { app } = fixture(registerAdminMediaUploadRoute);
  const baseUrl = await startTestServer(app, t);
  const response = await fetch(`${baseUrl}${BASE}/media`, {
    method: 'POST',
    headers: { ...RAW, 'x-media-filename': 'pixel.png', 'x-media-content-type': 'image/png', 'x-media-alt': 'A pixel' },
    body: PNG_BYTES,
  });
  assert.equal(response.status, 201);
  const { media } = await response.json() as Uploaded;
  assert.equal(media.contentType, 'image/png');
  assert.equal(media.byteSize, PNG_BYTES.byteLength);
});

test('media upload: a raw document takes its type from the filename', async () => {
  const { app } = fixture(registerAdminMediaUploadRoute);
  const text = Buffer.from('hello raw world');
  const result = await dispatchHttpRequest({
    app, method: 'POST', url: `${BASE}/media?kind=document&filename=notes.txt`, body: text, headers: RAW,
  });
  assert.equal(result.status, 201);
  const { media } = JSON.parse(result.body) as Uploaded;
  assert.deepEqual({ kind: media.kind, contentType: media.contentType, byteSize: media.byteSize }, { kind: 'document', contentType: 'text/plain', byteSize: text.byteLength });
});

test('media upload: the base64 JSON form still works through the same mount', async () => {
  const { app } = fixture(registerAdminMediaUploadRoute);
  const result = await dispatchJsonRequest(app, 'POST', `${BASE}/media`, { filename: 'pixel.png', contentType: 'image/png', dataBase64: PNG_BASE64 });
  assert.equal(result.status, 201);
  assert.equal((result.body as Uploaded).media.contentType, 'image/png');
});

test('media upload: a raw denial writes the exact 403 body for media.upload', async () => {
  const { app } = fixture(registerAdminMediaUploadRoute, { authorize: async () => ({ allowed: false, reason: 'no_grant' }) });
  const result = await dispatchHttpRequest({
    app, method: 'POST', url: `${BASE}/media?filename=pixel.png&contentType=image/png`, body: PNG_BYTES, headers: RAW,
  });
  assert.deepEqual({ status: result.status, body: JSON.parse(result.body) }, { status: 403, body: forbiddenBody('media.upload') });
});

test('media upload: a raw body without a filename or type is refused', async () => {
  const { app } = fixture(registerAdminMediaUploadRoute);
  const result = await dispatchHttpRequest({ app, method: 'POST', url: `${BASE}/media`, body: PNG_BYTES, headers: RAW });
  assert.deepEqual({ status: result.status, body: JSON.parse(result.body) }, {
    status: 400, body: { error: 'filename, contentType, and the file bytes are required' },
  });
});

test('media upload: a 40 MiB raw file grows the heap by less than 2x its size', async () => {
  const { app } = fixture(registerAdminMediaUploadRoute);
  // Allocated before the baseline: the client already owns these bytes, so only the route's own
  // copies are measured. The JSON form would add a decoded copy plus the stored one here.
  const file = Buffer.concat([PNG_BYTES, Buffer.alloc(40 * 1024 * 1024 - PNG_BYTES.byteLength)]);
  const before = process.memoryUsage().heapUsed;
  const result = await dispatchHttpRequest({
    app, method: 'POST', url: `${BASE}/media?filename=large.png&contentType=image/png`, body: file, headers: RAW,
  });
  const growth = process.memoryUsage().heapUsed - before;
  assert.equal(result.status, 201);
  assert.ok(growth < 2 * file.byteLength, `heap grew ${growth} bytes for a ${file.byteLength}-byte upload`);
});
