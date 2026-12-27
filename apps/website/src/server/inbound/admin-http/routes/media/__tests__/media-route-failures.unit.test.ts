import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import '#src/platform/site-dir/__tests__/helpers/isolated-catalog-home';
import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchHttpRequest, dispatchJsonRequest } from '#src/server/__tests__/helpers/in-process-http';
import { registerAdminMediaDeleteRoute, registerAdminMediaImportUrlRoute, registerAdminMediaTrashRoute, registerAdminMediaWhereUsedRoute } from '#src/server/runtime/composition/modules/media';
import { registerAdminMediaListRoute } from '../list.js';
import { registerAdminMediaOriginalRoute } from '../original.js';
import { registerAdminMediaGetProvidersRoute, registerAdminMediaPutProvidersRoute } from '#src/server/runtime/composition/modules/media';
import { registerAdminMediaReplaceRoute, registerAdminMediaTextRoute, registerAdminMediaUploadRoute } from '#src/server/runtime/composition/modules/media';
import { EgressRefusedError } from '#src/platform/http/index';
import { MAX_DOCUMENT_BYTES } from '@jini-ai/cms/media';
import { createCapturingResponse, startTestServer } from '#src/server/__tests__/helpers/http-test-server';
import { lastRouteHandler } from '#src/server/__tests__/helpers/last-route-handler';
import { WS, BASE, INTERNAL, allowed, fixture, testRouteFailureMatrix, type RouteFailureCase } from '#src/server/__tests__/helpers/admin-route-failures';

const routes: RouteFailureCase[] = [
  { name: 'media delete', register: registerAdminMediaDeleteRoute, method: 'DELETE', path: `${BASE}/media/media` , failure: {"message":"The media item removal could not be confirmed.","action":"Check the list before repeating the removal. Copy details and report this problem.","step":"Remove media item"} },
  { name: 'media import', register: ({ app, deps }) => registerAdminMediaImportUrlRoute({ errors: createRouteIncidentReporter().errors, app, deps }), method: 'POST', path: `${BASE}/media/import-url` , failure: {"message":"The media item operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"media item operation"} },
  { name: 'media list', register: registerAdminMediaListRoute, method: 'GET', path: `${BASE}/media` , failure: {"message":"The media library could not be loaded.","action":"Try loading them again. If it still fails, copy details and report this problem.","step":"Load media","includeAction":false} },
  { name: 'media original', register: registerAdminMediaOriginalRoute, method: 'GET', path: `${BASE}/media/media/original` , failure: {"message":"The media could not be loaded.","action":"Try loading them again. If it still fails, copy details and report this problem.","step":"Load media"} },
  { name: 'media providers', register: registerAdminMediaPutProvidersRoute, method: 'PUT', path: `${BASE}/media/providers`, coded: true , failure: {"message":"The media item save could not be completed.","action":"Check whether your changes were saved before repeating the save. Copy details and report this problem.","step":"Save media item"} },
  { name: 'media replace', register: ({ app, deps }) => registerAdminMediaReplaceRoute({ errors: createRouteIncidentReporter().errors, app, deps }), method: 'POST', path: `${BASE}/media/media/replace` , failure: {"message":"The media upload or change could not finish.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"media item operation","includeAction":false} },
  { name: 'media text', register: ({ app, deps }) => registerAdminMediaTextRoute({ errors: createRouteIncidentReporter().errors, app, deps }), method: 'GET', path: `${BASE}/media/media/text` , failure: {"message":"The media could not be loaded.","action":"Try loading them again. If it still fails, copy details and report this problem.","step":"Load media"} },
  { name: 'media trash', register: registerAdminMediaTrashRoute, method: 'POST', path: `${BASE}/media/media/trash` , failure: {"message":"The trash item operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"trash item operation"} },
  { name: 'media upload', register: registerAdminMediaUploadRoute, method: 'POST', path: `${BASE}/media`, body: { filename: 'a.png', contentType: 'image/png', dataBase64: 'YQ==' } , failure: {"message":"The media upload or change could not finish.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"media item operation","includeAction":false} },
  { name: 'media usage', register: ({ app, deps }) => registerAdminMediaWhereUsedRoute({ errors: createRouteIncidentReporter().errors, app, deps }), method: 'GET', path: `${BASE}/media/media/where-used` , failure: {"message":"The media could not be loaded.","action":"Try loading them again. If it still fails, copy details and report this problem.","step":"Load media"} },
];

testRouteFailureMatrix(routes);

for (const reason of ['not-found', 'version-changed']) {
  test(`media trash: concurrent ${reason} does not report a successful trash`, async () => {
    let input: unknown;
    let reads = 0;
    const { app } = fixture(registerAdminMediaTrashRoute, {
      mediaRepo: { findById: async () => { reads++; return { id: 'media', title: 'Photo', slug: 'photo', version: 7 }; } },
      clock: { nowIso: () => '2026-10-19T00:00:00.000Z' },
      removeMedia: async (value: unknown) => { input = value; return { ok: false, reason }; },
    });
    assert.deepEqual(await dispatchJsonRequest(app, 'POST', `${BASE}/media/media/trash`), {
      status: reason === 'not-found' ? 404 : 409,
      body: { error: reason === 'not-found' ? "media 'media' was not found" : "media 'media' changed while it was being trashed" },
    });
    assert.equal(reads, 1);
    assert.deepEqual(input, { workspaceId: WS, id: 'media', display: { title: 'Photo', subtitle: 'photo' },
      at: '2026-10-19T00:00:00.000Z', expectedVersion: 7, actor: { principalId: 'owner' } });
  });
}

test('media trash: disappearance after successful marker flip is 404', async () => {
  let reads = 0;
  const { app } = fixture(registerAdminMediaTrashRoute, {
    mediaRepo: { findById: async () => ++reads === 1 ? { title: 'Photo', slug: 'photo', version: 1 } : null },
    removeMedia: async () => ({ ok: true }),
  });
  assert.deepEqual(await dispatchJsonRequest(app, 'POST', `${BASE}/media/media/trash`), { status: 404, body: { error: "media 'media' was not found" } });
  assert.equal(reads, 2);
});

for (const body of [undefined, null, [], 'https://example.com/a.png', {}, { url: ' ' }, { url: 1 }]) {
  test(`media import: malformed input ${JSON.stringify(body)} never reaches outbound HTTP`, async () => {
    let requests = 0;
    const { app } = fixture(({ app, deps }) => registerAdminMediaImportUrlRoute({ errors: createRouteIncidentReporter().errors, app, deps }), {
      mediaImportHttpClient: { send: async () => { requests++; throw new Error('must not fetch'); } },
    });
    assert.deepEqual(await dispatchJsonRequest(app, 'POST', `${BASE}/media/import-url`, body), { status: 400, body: { error: 'url is required' } });
    assert.equal(requests, 0);
  });
}

for (const query of ['?offset=-1', '?offset=1.5', '?offset[]=1', '?offset=NaN']) {
  test(`media text: rejects invalid byte paging ${query}`, async () => {
    let reads = 0;
    const { app } = fixture(({ app, deps }) => registerAdminMediaTextRoute({ errors: createRouteIncidentReporter().errors, app, deps }), { mediaRepo: { findById: async () => { reads++; return null; } } });
    assert.deepEqual(await dispatchJsonRequest(app, 'GET', `${BASE}/media/media/text${query}`), {
      status: 400, body: { error: 'offset must be a non-negative byte offset' },
    });
    assert.equal(reads, 0);
  });
}

test('media replace: incomplete transactional capability refuses before decoding bytes', async () => {
  const { app } = fixture(({ app, deps }) => registerAdminMediaReplaceRoute({ errors: createRouteIncidentReporter().errors, app, deps }), {
    mediaRepo: { findById: async () => ({ id: 'media', status: 'active' }), replaceFileIfVersion: async () => true },
  });
  assert.deepEqual(await dispatchJsonRequest(app, 'POST', `${BASE}/media/media/replace`, { filename: 'bad' }), {
    status: 503, body: { error: 'media file replacement is unavailable', code: 'MEDIA_REPLACE_UNAVAILABLE' },
  });
});

for (const thrown of [new Error('private fetch failure'), new EgressRefusedError({ message: 'DNS 10.0.0.1' }, { callerSafeMessage: 'Target is not public' })]) {
  test(`media import: ${thrown.name} keeps transport details out of the response`, async () => {
    const logs: string[] = [];
    const { app, deps } = fixture(({ app, deps }) => registerAdminMediaImportUrlRoute({ errors: createRouteIncidentReporter().errors, app, deps }, { logEgressRefusal: line => logs.push(line) }), {
      mediaImportHttpClient: { send: async () => { throw thrown; } },
    });
    assertAdminResponse({ actual: await dispatchJsonRequest(app, 'POST', `${BASE}/media/import-url`, { url: 'https://example.com/photo.png' }), expected: {
      status: thrown instanceof EgressRefusedError ? 400 : 500,
      body: thrown instanceof EgressRefusedError ? { error: 'Target is not public' } : INTERNAL,
    } }, { failure: {"message":"The media item operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"media item operation"} });
    assert.equal(logs.length, thrown instanceof EgressRefusedError ? 1 : 0);
    if (thrown instanceof EgressRefusedError) assert.match(logs[0]!, /DNS 10\.0\.0\.1/);
    assert.deepEqual(await deps.mediaRepo.list({ workspaceId: WS }), []);
  });
}

test('media original: a missing asset is the shared NOT_FOUND envelope', async () => {
  const { app } = fixture(registerAdminMediaOriginalRoute, { mediaRepo: { findBySlug: async () => null, findById: async () => null } });
  assert.deepEqual(await dispatchJsonRequest(app, 'GET', `${BASE}/media/media/original`), { status: 404, body: { error: { code: 'NOT_FOUND', message: "media 'media' was not found" } } });
});

for (const [label, sizeOf, bytes] of [
  ['no size capability', undefined, Buffer.from('hello')],
  ['unknown size', async () => null, Buffer.from('hello')],
  ['bounded size', async () => 5, Buffer.from('hello')],
  ['oversized size', async () => MAX_DOCUMENT_BYTES + 1, Buffer.from('hello')],
  ['oversized bytes', async () => null, Buffer.alloc(MAX_DOCUMENT_BYTES + 1)],
] as const) {
  test(`document original: ${label} enforces size bounds and safe attachment headers`, async t => {
    let reads = 0;
    const filename = "report'(!)*.txt";
    const media = { id: 'media', slug: 'report', status: 'active', kind: 'document', title: "report'(!)*", originalFilename: filename, source: { sha256: 'hash' } };
    const { app } = fixture(registerAdminMediaOriginalRoute, {
      mediaRepo: { findBySlug: async () => media, findById: async () => media },
      assetBlobRepo: { findByHash: async () => ({ storageKey: 'private-key' }) },
      blobStore: { sizeOf, get: async () => { reads++; return bytes; } },
    });
    const origin = await startTestServer(app, t);
    const response = await fetch(`${origin}${BASE}/media/media/original`);
    if (label.startsWith('oversized')) {
      assert.equal(response.status, 500);
      assertAdminResponse({ actual: await response.json(), expected: INTERNAL }, { failure: {"message":"The media could not be loaded.","action":"Try loading them again. If it still fails, copy details and report this problem.","step":"Load media"} });
      assert.equal(reads, label === 'oversized size' ? 0 : 1);
    } else {
      assert.equal(response.status, 200);
      assert.equal(await response.text(), 'hello');
      // Express adds UTF-8 when setting the text/plain response header.
      assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('content-disposition'), "attachment; filename=\"document\"; filename*=UTF-8''report%27%28%21%29%2A.txt");
      assert.equal(reads, 1);
    }
  });
}

for (const body of [undefined, { filename: 'file', dataBase64: 'YQ==' }, { filename: 'file', contentType: 'image/png' },
  { filename: 'file', contentType: 'image/png', dataBase64: 7 }]) {
  test(`media upload: incomplete payload ${JSON.stringify(body)} is rejected before authorization or storage`, async () => {
    let checks = 0;
    const { app } = fixture(registerAdminMediaUploadRoute, { authorize: async () => { checks++; return { allowed: true }; } });
    assert.deepEqual(await dispatchJsonRequest(app, 'POST', `${BASE}/media`, body), { status: 400, body: { error: 'filename, contentType, and dataBase64 are required' } });
    assert.equal(checks, 0);
  });
}

test('media upload: JSON that cannot be converted to a content-type string returns a private parser failure', async () => {
  let checks = 0;
  const { app } = fixture(registerAdminMediaUploadRoute, { authorize: async () => { checks++; return { allowed: true }; } });
  const body = { filename: 'file.png', contentType: { toString: null, valueOf: null }, dataBase64: 'YQ==' };
  assertAdminResponse({ actual: await dispatchJsonRequest(app, 'POST', `${BASE}/media`, body), expected: { status: 500, body: INTERNAL } }, { failure: {"message":"The media upload or change could not finish.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"media item operation","includeAction":false} });
  assert.equal(checks, 0);
});

test('document original: a legacy record without an original filename fails privately', async () => {
  const media = { id: 'media', kind: 'document', status: 'active', title: 'Legacy', source: { sha256: 'hash' } };
  const { app } = fixture(registerAdminMediaOriginalRoute, {
    mediaRepo: { findById: async () => media },
    assetBlobRepo: { findByHash: async () => ({ storageKey: 'original' }) },
    blobStore: { get: async () => Buffer.from('legacy') },
  });
  assertAdminResponse({ actual: await dispatchJsonRequest(app, 'GET', `${BASE}/media/media/original`), expected: { status: 500, body: INTERNAL } }, { failure: {"message":"The media could not be loaded.","action":"Try loading them again. If it still fails, copy details and report this problem.","step":"Load media"} });
});

for (const body of [undefined, { filename: 'file', contentType: 'image/png' }, { filename: 'file', contentType: 1, dataBase64: 'YQ==' },
  { filename: 'file', contentType: 'image/png', dataBase64: 1 }, { filename: ' ', contentType: 'image/png', dataBase64: 'YQ==' }]) {
  test(`media replace: malformed replacement ${JSON.stringify(body)} leaves the source unchanged`, async () => {
    let writes = 0;
    const { app } = fixture(({ app, deps }) => registerAdminMediaReplaceRoute({ errors: createRouteIncidentReporter().errors, app, deps }), {
      mediaRepo: { findById: async () => ({ id: 'media', status: 'active' }),
        replaceFileIfVersion: async () => { writes++; }, saveRenditionIfSource: async () => { writes++; } },
    });
    assert.deepEqual(await dispatchJsonRequest(app, 'POST', `${BASE}/media/media/replace`, body), {
      status: 400, body: { error: 'filename, contentType, and dataBase64 are required' },
    });
    assert.equal(writes, 0);
  });
}

test('media providers: omitted provider map clears the whole set', async () => {
  const { app, deps } = fixture(required => {
    registerAdminMediaGetProvidersRoute(required);
    registerAdminMediaPutProvidersRoute(required);
  });
  const url = `${BASE}/media/providers`;
  const current = await dispatchHttpRequest({ app, method: 'GET', url });
  assert.equal(current.status, 200);
  assert.equal(typeof current.headers.etag, 'string');
  const saved = await dispatchHttpRequest({ app, method: 'PUT', url,
    headers: { 'if-match': String(current.headers.etag) }, body: { openai: { apiKey: 'test-key' } } });
  assert.equal(saved.status, 200);
  assert.equal(typeof saved.headers.etag, 'string');
  const cleared = await dispatchHttpRequest({ app, method: 'PUT', url, headers: { 'if-match': String(saved.headers.etag) } });
  assert.deepEqual({ status: cleared.status, body: JSON.parse(cleared.body) }, { status: 200, body: {} });
  assert.deepEqual(await deps.mediaProviderCredentialRepo.listByWorkspaceId({ workspaceId: WS }), []);
});

test('media list: documents include only active records and keep their type tied to filename', async t => {
  const { app, deps } = fixture(registerAdminMediaListRoute);
  const record = { id: 'active-doc', workspaceId: WS, kind: 'document' as const, slug: 'document', title: 'Document',
    originalFilename: 'document.txt', status: 'active' as const, version: 1, source: { sha256: 'same-bytes' },
    alt: '', caption: '', credit: '', width: null, height: null, cssClass: null, htmlAttributes: null,
    createdAt: '2026-10-19T00:00:00.000Z', updatedAt: '2026-10-19T00:00:00.000Z', createdBy: 'owner' };
  await deps.mediaRepo.save(record);
  await deps.mediaRepo.save({ ...record, id: 'trashed-doc', slug: 'trashed', status: 'trashed' });
  const origin = await startTestServer(app, t);
  const response = await fetch(`${origin}${BASE}/media?kind=document`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const body = await response.json() as { media: Array<{ id: string; contentType: string; publicUrl: string | null }> };
  assert.deepEqual(body.media.map(row => ({ id: row.id, contentType: row.contentType, publicUrl: row.publicUrl })), [{ id: 'active-doc', contentType: 'text/plain', publicUrl: null }]);
});

test('media list: an unknown ?kind is a 400 before authorization or any repository read', async () => {
  let authorizations = 0;
  let reads = 0;
  const { app } = fixture(registerAdminMediaListRoute, {
    authorize: async () => { authorizations++; return { allowed: true, reason: 'matched' }; },
    mediaRepo: { list: async () => { reads++; return []; } },
  });
  assert.deepEqual(await dispatchJsonRequest(app, 'GET', `${BASE}/media?kind=video`), { status: 400, body: { error: 'invalid media kind' } });
  assert.equal(authorizations, 0);
  assert.equal(reads, 0);
});

test('media import: with no injected logger, an egress refusal\'s full diagnosis goes to the operator console only', async t => {
  const warnings: unknown[][] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args); });
  const { app } = fixture(({ app, deps }) => registerAdminMediaImportUrlRoute({ errors: createRouteIncidentReporter().errors, app, deps }), {
    mediaImportHttpClient: { send: async () => { throw new EgressRefusedError({ message: 'DNS 10.0.0.1' }, { callerSafeMessage: 'Target is not public' }); } },
  });
  assert.deepEqual(await dispatchJsonRequest(app, 'POST', `${BASE}/media/import-url`, { url: 'https://example.com/photo.png' }), {
    status: 400, body: { error: 'Target is not public' },
  });
  assert.deepEqual(warnings, [['[media-import] admin URL import refused: DNS 10.0.0.1']]);
});

test('media text: valid paging of an absent document is 404 and repository failure is 500', async () => {
  for (const [findById, status] of [[async () => null, 404], [async () => { throw new Error('private'); }, 500]] as const) {
    const { app } = fixture(({ app, deps }) => registerAdminMediaTextRoute({ errors: createRouteIncidentReporter().errors, app, deps }), { mediaRepo: { findById } });
    const response = await dispatchJsonRequest(app, 'GET', `${BASE}/media/media/text?offset=0`);
    assert.equal(response.status, status);
    assertAdminResponse({ actual: response.body, expected: status === 500 ? INTERNAL : { error: 'document was not found' } }, { failure: {"message":"The media could not be loaded.","action":"Try loading them again. If it still fails, copy details and report this problem.","step":"Load media"} });
  }
});

test('media usage: unknown asset is 404 and no reference information is queried', async () => {
  let queries = 0;
  const { app } = fixture(({ app, deps }) => registerAdminMediaWhereUsedRoute({ errors: createRouteIncidentReporter().errors, app, deps }), {
    mediaRepo: { findById: async () => null },
    entryRefsRepo: { findByTarget: async () => { queries++; return []; } },
    postRepo: { list: async () => { queries++; return []; } },
  });
  assert.deepEqual(await dispatchJsonRequest(app, 'GET', `${BASE}/media/media/where-used`), { status: 404, body: { error: 'media was not found' } });
  assert.equal(queries, 0);
});

test('media usage: a denied media.read is the route\'s own 403 body (no details) and reads nothing (w3 C4 pin)', async () => {
  let reads = 0;
  const { app } = fixture(({ app, deps }) => registerAdminMediaWhereUsedRoute({ errors: createRouteIncidentReporter().errors, app, deps }), {
    authorize: async () => ({ allowed: false, reason: 'no_role' }),
    mediaRepo: { findById: async () => { reads++; return null; } },
  });
  assert.deepEqual(await dispatchJsonRequest(app, 'GET', `${BASE}/media/media/where-used`), { status: 403, body: { error: 'media.read is required', code: 'FORBIDDEN' } });
  assert.equal(reads, 0);
});

test('media usage (direct invoke): missing :workspaceId 404s and a missing :mediaId is looked up as "", never "undefined"', async () => {
  const lookedUp: string[] = [];
  const { app } = fixture(({ app, deps }) => registerAdminMediaWhereUsedRoute({ errors: createRouteIncidentReporter().errors, app, deps }), {
    mediaRepo: { findById: async ({ id }: { id: string }) => { lookedUp.push(id); return null; } },
  });
  const handler = lastRouteHandler(app, 'get', '/api/admin/v1/workspaces/:workspaceId/media/:mediaId/where-used');
  const noWorkspace = createCapturingResponse();
  await handler({ params: {} }, noWorkspace.res);
  assert.deepEqual(noWorkspace.capture, { statusCode: 404, jsonBody: { error: 'workspace was not found' } });
  const noMedia = createCapturingResponse();
  noMedia.res.locals.principal = { id: 'owner' };
  await handler({ params: { workspaceId: WS } }, noMedia.res);
  assert.deepEqual(noMedia.capture, { statusCode: 404, jsonBody: { error: 'media was not found' } });
  assert.deepEqual(lookedUp, ['']);
});
