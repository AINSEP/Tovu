import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request, type IncomingMessage } from 'node:http';
import { duplexPair } from 'node:stream';
import { text as readText } from 'node:stream/consumers';
import { MAX_UPLOAD_BYTES, VIDEO_UPLOAD_LIMIT_BYTES } from '@tovu/contracts/upload-limits';

import { dispatchJsonRequest } from '#src/server/__tests__/helpers/in-process-http';
import { BASE, fixture } from '#src/server/__tests__/helpers/admin-route-failures';
import { registerAdminMediaUploadRoute } from '#src/server/runtime/composition/modules/media';
import { forbiddenBody, PNG_BASE64 } from './media-route-harness.js';

/** Exercise Node's HTTP parser and Express over a memory socket. In particular, never set req.body
 * to a pre-parsed Buffer, which would skip the upload reader and its allocation costs. */
async function postRaw(
  { app, url, body, headers = RAW }: { app: ReturnType<typeof fixture>['app']; url: string; body?: Buffer; headers?: Record<string, string> },
  { sample, chunked = false }: { sample?: () => void; chunked?: boolean } = {},
) {
  const [client, socket] = duplexPair();
  const server = createServer(app);
  server.emit('connection', socket);
  const req = request({
    method: 'POST', path: url, createConnection: () => client,
    headers: { connection: 'close', ...headers, ...(body && !chunked ? { 'content-length': body.length } : {}) },
  });
  const reply = once(req, 'response', { signal: AbortSignal.timeout(10_000) });
  try {
    // No body means only headers are sent. Refusals must arrive without waiting for the payload.
    req.flushHeaders();
    if (body) {
      const step = 64 * 1024;
      for (let i = 0; i < body.length; i += step) {
        if (!req.write(body.subarray(i, i + step))) await once(req, 'drain');
        sample?.();
      }
      req.end();
    }
    const [res] = await reply as [IncomingMessage];
    return { status: res.statusCode, body: await readText(res) };
  } finally {
    client.destroy();
    socket.destroy();
  }
}

const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64');
const RAW = { 'content-type': 'application/octet-stream' };
type Uploaded = { media: { id: string; alt: string; kind: string; contentType: string; byteSize: number | null; sha256: string } };

const storedBytes = async (deps: Awaited<ReturnType<typeof fixture>>['deps'], sha256: string): Promise<Buffer> => {
  const blob = await deps.assetBlobRepo.findByHash({ workspaceId: deps.workspaceId, sha256 });
  assert.ok(blob);
  return Buffer.from(await deps.blobStore.get({ storageKey: blob.storageKey }));
};

test('media upload: a raw octet-stream body is stored unchanged, named by the query', async () => {
  const { app, deps } = fixture(registerAdminMediaUploadRoute);
  const result = await postRaw({
    app, url: `${BASE}/media?filename=pixel.png&contentType=image/jpeg&alt=A%20%26%20B&caption=Photo&credit=Ada`, body: PNG_BYTES, headers: RAW,
  });
  assert.equal(result.status, 201);
  const { media } = JSON.parse(result.body) as Uploaded;
  assert.deepEqual({ kind: media.kind, contentType: media.contentType, byteSize: media.byteSize }, { kind: 'media', contentType: 'image/png', byteSize: PNG_BYTES.byteLength });
  assert.deepEqual(await storedBytes(deps, media.sha256), PNG_BYTES);
  const row = await deps.mediaRepo.findById({ workspaceId: deps.workspaceId, id: media.id });
  assert.deepEqual([row?.alt, row?.caption, row?.credit, row?.createdBy], ['A & B', 'Photo', 'Ada', 'owner']);
  const recorded = await deps.mediaContentTypeStore.getMany({ workspaceId: deps.workspaceId, sha256s: [media.sha256] });
  assert.equal(recorded.get(media.sha256), 'image/png');
});

test('media upload: x-media-* headers name a raw octet-stream upload', async () => {
  const { app } = fixture(registerAdminMediaUploadRoute);
  const response = await postRaw({
    app, url: `${BASE}/media`,
    headers: { ...RAW, 'x-media-filename': 'pixel.png', 'x-media-content-type': 'image/png', 'x-media-alt': 'A pixel' },
    body: PNG_BYTES,
  });
  assert.equal(response.status, 201);
  const { media } = JSON.parse(response.body) as Uploaded;
  assert.equal(media.alt, 'A pixel');
  assert.equal(media.contentType, 'image/png');
  assert.equal(media.byteSize, PNG_BYTES.byteLength);
});

test('media upload: a raw document takes its type from the filename', async () => {
  const { app } = fixture(registerAdminMediaUploadRoute);
  const text = Buffer.from('hello raw world');
  const result = await postRaw({
    app, url: `${BASE}/media?kind=document&filename=notes.txt`, body: text, headers: RAW,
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
  const result = await postRaw({
    app, url: `${BASE}/media?filename=pixel.png&contentType=image/png`, headers: { ...RAW, 'content-length': String(PNG_BYTES.length) },
  });
  assert.deepEqual({ status: result.status, body: JSON.parse(result.body) }, { status: 403, body: forbiddenBody('media.upload') });
});

test('media upload: a raw body without a filename or type is refused', async () => {
  const { app } = fixture(registerAdminMediaUploadRoute);
  const result = await postRaw({ app, url: `${BASE}/media`, body: PNG_BYTES, headers: RAW });
  assert.deepEqual({ status: result.status, body: JSON.parse(result.body) }, {
    status: 400, body: { error: 'filename, contentType, and the file bytes are required' },
  });
});

test('media upload: foreign workspaces and excessive lengths are refused before the first byte', async () => {
  const { app } = fixture(registerAdminMediaUploadRoute);
  const headers = { ...RAW, 'content-length': String(MAX_UPLOAD_BYTES + 1) };
  const foreign = await postRaw({ app, url: '/api/admin/v1/workspaces/other/media?filename=x.png&contentType=image/png', headers });
  assert.equal(foreign.status, 404);
  for (const [query, length] of [
    ['filename=x.png&contentType=image/png', MAX_UPLOAD_BYTES + 1],
    ['filename=x.txt&kind=document&contentType=video/mp4', MAX_UPLOAD_BYTES + 1],
    ['filename=x.mp4&contentType=video/mp4', VIDEO_UPLOAD_LIMIT_BYTES + 1],
  ] as const) {
    const result = await postRaw({ app, url: `${BASE}/media?${query}`, headers: { ...RAW, 'content-length': String(length) } });
    assert.equal(result.status, 413);
    assert.deepEqual(JSON.parse(result.body), { error: 'Request body is too large.', code: 'PAYLOAD_TOO_LARGE' });
  }
});

test('media upload: a 40 MiB chunked file peaks below 2x its size including Buffer memory', async (t) => {
  const { app, deps } = fixture(registerAdminMediaUploadRoute);
  const file = Buffer.alloc(40 * 1024 * 1024);
  PNG_BYTES.copy(file);
  const before = process.memoryUsage();
  let peak = 0;
  const sample = () => {
    const usage = process.memoryUsage();
    // Track positive deltas independently so garbage collected on one side cannot mask a copy on the other.
    peak = Math.max(peak, Math.max(0, usage.heapUsed - before.heapUsed) + Math.max(0, usage.arrayBuffers - before.arrayBuffers));
  };
  const put = deps.blobStore.put.bind(deps.blobStore);
  t.mock.method(deps.blobStore, 'put', (input: Parameters<typeof put>[0]) => {
    sample();
    return put(input);
  });
  const timer = setInterval(sample, 1);
  t.after(() => clearInterval(timer));
  const result = await postRaw({
    app, url: `${BASE}/media?filename=large.png&contentType=image/png`, body: file,
  }, { chunked: true, sample });
  sample();
  assert.equal(result.status, 201, result.body);
  assert.equal(JSON.parse(result.body).media.sha256, createHash('sha256').update(file).digest('hex'));
  assert.ok(peak < 2 * file.byteLength, `peak grew ${peak} bytes for a ${file.byteLength}-byte upload`);
});

test('media upload: chunked overflow stops before storage', async (t) => {
  const { app, deps } = fixture(registerAdminMediaUploadRoute);
  const put = t.mock.method(deps.blobStore, 'put');
  const file = Buffer.alloc(MAX_UPLOAD_BYTES + 1);
  PNG_BYTES.copy(file);
  const result = await postRaw({ app, url: `${BASE}/media?filename=large.png&contentType=image/png`, body: file }, { chunked: true });
  assert.equal(result.status, 413);
  assert.equal(put.mock.callCount(), 0);
});

test('media upload: a video above the ordinary cap streams into the staged writer', async (t) => {
  const { app, deps } = fixture(registerAdminMediaUploadRoute);
  const file = Buffer.alloc(MAX_UPLOAD_BYTES + 1);
  file.write('ftypisom', 4);
  const put = t.mock.method(deps.blobStore, 'put');
  const hash = createHash('sha256');
  let written = 0;
  deps.blobStore.resolveStagedWriter = async () => async ({ openChunks, sha256 }) => {
    for await (const chunk of openChunks({})) {
      written += chunk.byteLength;
      hash.update(chunk);
    }
    return { storageKey: sha256 };
  };
  const result = await postRaw({ app, url: `${BASE}/media?filename=clip.mp4&contentType=video/mp4`, body: file });
  assert.equal(result.status, 201, result.body);
  const { media } = JSON.parse(result.body) as Uploaded;
  assert.equal(media.contentType, 'video/mp4');
  assert.equal(media.byteSize, file.length);
  assert.equal(written, file.length);
  assert.equal(hash.digest('hex'), createHash('sha256').update(file).digest('hex'));
  assert.equal(put.mock.callCount(), 0);
});
