import assert from 'node:assert/strict';
import test from 'node:test';
import type { HttpRequest } from '@jini-ai/core/primitives';
import { createMeilisearchEmulator, parseFilter, type MeilisearchEmulator } from '../fixtures/meilisearch-emulator.js';

const HOST = 'https://emulator.test';

function request({ emulator, method, route, body }: {
  emulator: MeilisearchEmulator; method: HttpRequest['method']; route: string; body?: unknown;
}, { authorization = 'Bearer fixture-key' } = {}) {
  return emulator.handle({ request: { method, url: HOST + route, timeoutMs: 1000, headers: { Authorization: authorization },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) } });
}

function json({ emulator, method, route, body }: Parameters<typeof request>[0]) {
  const response = request({ emulator, method, route, body });
  assert.equal(response.headers['content-type'], 'application/json');
  return { status: response.status, body: JSON.parse(response.bodyText) };
}

function commit({ emulator, method, route, body }: Parameters<typeof request>[0]) {
  const accepted = json({ emulator, method, route, body });
  assert.equal(accepted.status, 202);
  const result = json({ emulator, method: 'GET', route: `/tasks/${accepted.body.taskUid}` });
  assert.deepEqual(result, { status: 200, body: { uid: accepted.body.taskUid, status: 'succeeded' } });
}

function seeded({ docs, settings }: { docs: readonly Record<string, unknown>[]; settings?: Record<string, unknown> }) {
  const emulator = createMeilisearchEmulator({ host: HOST, apiKey: 'fixture-key' });
  commit({ emulator, method: 'POST', route: '/indexes', body: { uid: 'catalog' } });
  if (settings !== undefined) commit({ emulator, method: 'PATCH', route: '/indexes/catalog/settings', body: settings });
  commit({ emulator, method: 'POST', route: '/indexes/catalog/documents?primaryKey=id', body: docs });
  return emulator;
}

function assertError({ emulator, method, route, body, code, status = 400 }: Parameters<typeof request>[0] & { code: string; status?: number }) {
  assert.deepEqual(json({ emulator, method, route, body }), { status, body: {
    message: `emulated ${code}`, code, type: 'invalid_request', link: `https://docs.meilisearch.com/errors#${code}`,
  } });
}

test('filter grammar retains escaped strings, scalar types and every AND clause', () => {
  assert.deepEqual(parseFilter('tags IN ["a\\"b", "c\\\\d", true, false, -2.5, 0] AND _site = "west"   '), [
    { attribute: 'tags', values: ['a"b', 'c\\d', 'true', 'false', '-2.5', '0'] },
    { attribute: '_site', values: ['west'] },
  ]);
  assert.deepEqual(parseFilter('tags IN []'), [{ attribute: 'tags', values: [] }]);
});

for (const filter of ['', ' ', '@', '1 = 2', 'a', 'a =', 'a = [', 'a = ]', 'a = ,', 'a = =',
  'a = bare', 'a IN 1', 'a IN [', 'a IN [1 2]', 'a IN [bare]', 'a = 1 OR b = 2', 'a = 1 AND', 'a = "unterminated']) {
  test(`filter grammar refuses malformed input ${JSON.stringify(filter)}`, () => {
    assert.equal(parseFilter(filter), undefined);
  });
}

test('transport refuses wrong origin, missing authorization and unknown routes', () => {
  const emulator = createMeilisearchEmulator({ host: HOST, apiKey: 'fixture-key' });
  assert.throws(() => emulator.handle({ request: { method: 'GET', url: 'https://emulator.test.evil/tasks', timeoutMs: 1000, headers: {} } }), {
    name: 'Error', message: 'emulator: request to an unexpected origin https://emulator.test.evil/tasks',
  });
  const unauthorized = request({ emulator, method: 'GET', route: '/tasks' }, { authorization: '' });
  assert.equal(unauthorized.status, 401);
  assert.deepEqual(JSON.parse(unauthorized.bodyText), { message: 'emulated invalid_api_key', code: 'invalid_api_key', type: 'auth', link: 'https://docs.meilisearch.com/errors#invalid_api_key' });
  assertError({ emulator, method: 'GET', route: '/unknown', code: 'not_found', status: 404 });
  for (const uid of ['missing', '99']) assertError({ emulator, method: 'GET', route: `/tasks/${uid}`, code: 'task_not_found', status: 404 });
});

test('writes remain invisible until polling processes the ordered task queue', () => {
  const emulator = createMeilisearchEmulator({ host: HOST, apiKey: 'fixture-key' }, { pollsBeforeDone: 1 });
  assert.equal(emulator.taskCount(), 0);
  assert.equal(emulator.documents('catalog'), undefined);
  assert.deepEqual(json({ emulator, method: 'POST', route: '/indexes', body: { uid: 'catalog' } }), {
    status: 202, body: { taskUid: 0, status: 'enqueued', enqueuedAt: '2026-10-21T00:00:00Z' },
  });
  json({ emulator, method: 'PATCH', route: '/indexes/catalog/settings', body: { filterableAttributes: ['site'] } });
  json({ emulator, method: 'POST', route: '/indexes/catalog/documents?primaryKey=id', body: [{ id: 'a', site: 'west' }] });
  assert.equal(emulator.documents('catalog'), undefined);
  assert.deepEqual(json({ emulator, method: 'GET', route: '/tasks/2' }).body, { uid: 2, status: 'processing' });
  assert.equal(emulator.documents('catalog'), undefined);
  assert.deepEqual(json({ emulator, method: 'GET', route: '/tasks/2' }).body, { uid: 2, status: 'succeeded' });
  assert.deepEqual(emulator.documents('catalog'), [{ id: 'a', site: 'west' }]);
  assert.equal(emulator.taskCount(), 3);
  assert.deepEqual(json({ emulator, method: 'GET', route: '/tasks/2' }).body, { uid: 2, status: 'succeeded' });
  assert.deepEqual(json({ emulator, method: 'POST', route: '/indexes/catalog/documents/fetch', body: { filter: 'site = "west"' } }).body.results, [{ id: 'a', site: 'west' }]);
});

test('task listing is newest first and independently filters index, status and page size', () => {
  const emulator = createMeilisearchEmulator({ host: HOST, apiKey: 'fixture-key' });
  commit({ emulator, method: 'POST', route: '/indexes', body: { uid: 'catalog' } });
  json({ emulator, method: 'POST', route: '/indexes', body: { uid: 'other' } });
  json({ emulator, method: 'DELETE', route: '/indexes/catalog' });
  assert.deepEqual(json({ emulator, method: 'GET', route: '/tasks' }).body, { results: [
    { uid: 2, indexUid: 'catalog', status: 'enqueued' }, { uid: 1, indexUid: 'other', status: 'enqueued' }, { uid: 0, indexUid: 'catalog', status: 'succeeded' },
  ], limit: 20, total: 3 });
  assert.deepEqual(json({ emulator, method: 'GET', route: '/tasks?indexUids=catalog&statuses=enqueued&limit=1' }).body, {
    results: [{ uid: 2, indexUid: 'catalog', status: 'enqueued' }], limit: 1, total: 1,
  });
  assert.deepEqual(json({ emulator, method: 'GET', route: '/tasks?statuses=succeeded&limit=0' }).body, { results: [], limit: 0, total: 1 });
  assert.deepEqual(json({ emulator, method: 'GET', route: '/tasks?indexUids=missing' }).body, { results: [], limit: 20, total: 0 });
});

test('duplicate creation and missing deletion fail asynchronously without changing existing documents', () => {
  const emulator = seeded({ docs: [{ id: 'a', title: 'retained' }] });
  const duplicate = json({ emulator, method: 'POST', route: '/indexes', body: { uid: 'catalog' } }).body.taskUid;
  const expected = { uid: duplicate, status: 'failed', error: { message: 'emulated', code: 'index_already_exists', type: 'invalid_request' } };
  assert.deepEqual(json({ emulator, method: 'GET', route: `/tasks/${duplicate}` }).body, expected);
  assert.deepEqual(json({ emulator, method: 'GET', route: `/tasks/${duplicate}` }).body, expected);
  assert.deepEqual(emulator.documents('catalog'), [{ id: 'a', title: 'retained' }]);
  commit({ emulator, method: 'DELETE', route: '/indexes/catalog' });
  assert.equal(emulator.documents('catalog'), undefined);
  const deletion = json({ emulator, method: 'DELETE', route: '/indexes/catalog' }).body.taskUid;
  assert.deepEqual(json({ emulator, method: 'GET', route: `/tasks/${deletion}` }).body, { uid: deletion, status: 'failed', error: { message: 'emulated', code: 'index_not_found', type: 'invalid_request' } });
});

test('index ids enforce the wire alphabet and 400 character boundary', () => {
  const emulator = createMeilisearchEmulator({ host: HOST, apiKey: 'fixture-key' });
  for (const uid of ['a', 'A_0-', 'x'.repeat(399), 'x'.repeat(400)]) commit({ emulator, method: 'POST', route: '/indexes', body: { uid } });
  for (const uid of ['', 'x'.repeat(401), 'bad!', 'a\n']) assertError({ emulator, method: 'POST', route: '/indexes', body: { uid }, code: 'invalid_index_uid' });
  assertError({ emulator, method: 'POST', route: '/indexes', code: 'invalid_index_uid' });
});

test('document writes require a primary key and array payload and reject invalid ids atomically', () => {
  const emulator = seeded({ docs: [{ id: 'old', title: 'untouched' }] });
  assertError({ emulator, method: 'POST', route: '/indexes/catalog/documents', body: [], code: 'missing_primary_key' });
  for (const body of [undefined, {}, null]) assertError({ emulator, method: 'POST', route: '/indexes/catalog/documents?primaryKey=id', body, code: 'malformed_payload' });
  for (const id of [undefined, 1, '', 'bad!', 'x'.repeat(512)]) for (const position of [0, 1, 2]) {
    const uid = json({ emulator, method: 'POST', route: '/indexes/catalog/documents?primaryKey=id', body: [{ id: 'first' }, { id: 'middle' }, { id: 'last' }].map((doc, index) => index === position ? { id } : doc) }).body.taskUid;
    assert.deepEqual(json({ emulator, method: 'GET', route: `/tasks/${uid}` }).body, { uid, status: 'failed', error: { message: 'emulated', code: 'invalid_document_id', type: 'invalid_request' } });
    assert.deepEqual(emulator.documents('catalog'), [{ id: 'old', title: 'untouched' }]);
  }
  for (const id of ['a', 'A_0-', 'x'.repeat(510), 'x'.repeat(511)]) commit({ emulator, method: 'POST', route: '/indexes/catalog/documents?primaryKey=id', body: [{ id }] });
});

test('document replacement removes old fields and settings retain absent attributes', () => {
  const emulator = seeded({ docs: [{ id: 'a', obsolete: true, site: 'east' }], settings: { filterableAttributes: ['site'], searchableAttributes: ['title'] } });
  commit({ emulator, method: 'POST', route: '/indexes/catalog/documents?primaryKey=id', body: [{ id: 'a', title: 'new', site: 'west' }] });
  commit({ emulator, method: 'PATCH', route: '/indexes/catalog/settings' });
  assert.deepEqual(emulator.documents('catalog'), [{ id: 'a', title: 'new', site: 'west' }]);
  assert.deepEqual(json({ emulator, method: 'POST', route: '/indexes/catalog/documents/fetch', body: { filter: 'site = "west"' } }).body.results, [{ id: 'a', title: 'new', site: 'west' }]);
  assert.equal(json({ emulator, method: 'POST', route: '/indexes/catalog/search', body: { q: 'new' } }).body.estimatedTotalHits, 1);
  commit({ emulator, method: 'PATCH', route: '/indexes/auto/settings', body: {} });
  assert.deepEqual(emulator.documents('auto'), []);
});

for (const kind of ['documents/fetch', 'search']) test(`${kind} rejects missing indexes, malformed filters and nonfilterable attributes`, () => {
  const emulator = seeded({ docs: [{ id: 'a', site: 'west' }] });
  assertError({ emulator, method: 'POST', route: `/indexes/missing/${kind}`, code: 'index_not_found', status: 404 });
  const code = kind === 'search' ? 'invalid_search_filter' : 'invalid_document_filter';
  for (const filter of [42, 'site =', 'site = "west"']) assertError({ emulator, method: 'POST', route: `/indexes/catalog/${kind}`, body: { filter }, code });
});

test('fetch filters arrays, nulls and scalars, then projects and pages processed documents', () => {
  const emulator = seeded({ settings: { filterableAttributes: ['tags', 'active', 'score'] }, docs: [
    { id: 'a', tags: ['east', 'west'], active: true, score: -2.5 }, { id: 'b', tags: null, active: true },
    { id: 'c', tags: 'west', active: false, score: -2.5 }, { id: 'd', active: true },
  ] });
  assert.deepEqual(json({ emulator, method: 'POST', route: '/indexes/catalog/documents/fetch', body: {
    filter: 'tags IN ["west"] AND score = -2.5', fields: ['id', 'absent'], offset: 1, limit: 1,
  } }).body, { results: [{ id: 'c' }], offset: 1, limit: 1, total: 2 });
  assert.deepEqual(json({ emulator, method: 'POST', route: '/indexes/catalog/documents/fetch', body: { filter: 'active = true' } }).body.results.map((doc: { id: string }) => doc.id), ['a', 'b', 'd']);
  assert.equal(json({ emulator, method: 'POST', route: '/indexes/catalog/documents/fetch' }).body.total, 4);
  assert.deepEqual(json({ emulator, method: 'POST', route: '/indexes/catalog/search', body: { filter: 'active = false' } }).body.hits.map((doc: { id: string }) => doc.id), ['c']);
});

test('search ranks exact and prefix above typos, requires every term, and respects searchable fields', () => {
  const emulator = seeded({ settings: { searchableAttributes: ['title', 'missing'] }, docs: [
    { id: 'typo', title: 'alpga beta', body: 'hidden secret' }, { id: 'exact', title: 'alpha beta' },
    { id: 'tie', title: 'alpha betamax' }, { id: 'partial', title: 'alpha' },
  ] });
  const body = json({ emulator, method: 'POST', route: '/indexes/catalog/search', body: { q: 'alpha beta', showRankingScore: true, attributesToRetrieve: ['id'] } }).body;
  assert.deepEqual(body.hits, [
    { id: 'exact', _formatted: { id: 'exact', body: '' }, _rankingScore: 1 },
    { id: 'tie', _formatted: { id: 'tie', body: '' }, _rankingScore: 1 },
    { id: 'typo', _formatted: { id: 'typo', body: 'hidden secret' }, _rankingScore: 0.75 },
  ]);
  assert.equal(body.estimatedTotalHits, 3);
  assert.equal(json({ emulator, method: 'POST', route: '/indexes/catalog/search', body: { q: 'secret' } }).body.estimatedTotalHits, 0);
  assert.deepEqual(json({ emulator, method: 'POST', route: '/indexes/catalog/search', body: { q: 'alpha beta', offset: 1, limit: 1, attributesToRetrieve: ['id', 'absent'] } }).body.hits, [{ id: 'tie', _formatted: { id: 'tie', body: '' } }]);
});

for (const [q, title, score] of [['cats', 'cuts', 0], ['apple', 'appla', 0.5], ['appla', 'apple', 0.5], ['abcdefgh', 'abcdefxx', 0], ['abcdefghi', 'abcdefgxx', 0.5], ['abcdefghi', 'abcdefxxx', 0], ['alph bet', 'alpha beta', 0]] as const) {
  test(`search typo budget ${q} against ${title}`, () => {
    const emulator = seeded({ docs: [{ id: 'a', title, body: '!!!' }] });
    const result = json({ emulator, method: 'POST', route: '/indexes/catalog/search', body: { q, showRankingScore: true } }).body;
    assert.equal(result.estimatedTotalHits, score === 0 ? 0 : 1);
    assert.deepEqual(result.hits.map((hit: { _rankingScore: number }) => hit._rankingScore), score === 0 ? [] : [score]);
  });
}

test('search crops around the first hit and applies custom and default highlight tags', () => {
  const emulator = seeded({ docs: [{ id: 'a', body: 'zero one two three needle five six seven eight' }] });
  assert.equal(json({ emulator, method: 'POST', route: '/indexes/catalog/search', body: {
    q: 'needle', cropLength: 3, highlightPreTag: '<b>', highlightPostTag: '</b>',
  } }).body.hits[0]._formatted.body, '…three <b>needle</b> five…');
  assert.equal(json({ emulator, method: 'POST', route: '/indexes/catalog/search', body: { q: 'zero' } }).body.hits[0]._formatted.body, '<em>zero</em> one two three needle five six seven eight');
  assert.equal(json({ emulator, method: 'POST', route: '/indexes/catalog/search', body: { q: 'eight', cropLength: 3 } }).body.hits[0]._formatted.body, '…six seven <em>eight</em>');
  assert.deepEqual(json({ emulator, method: 'POST', route: '/indexes/catalog/search' }).body, {
    hits: [{ id: 'a', body: 'zero one two three needle five six seven eight', _formatted: { id: 'a', body: 'zero one two three needle five six seven eight' } }],
    query: '', offset: 0, limit: 20, estimatedTotalHits: 1, processingTimeMs: 0,
  });
});

test('search preserves punctuation-only bodies and the default ten-word crop', () => {
  const emulator = seeded({ docs: [
    { id: 'punctuation', title: 'visible', body: '!!!' },
    { id: 'long', body: 'one two three four five six seven eight nine ten eleven twelve' },
  ] });
  assert.deepEqual(json({ emulator, method: 'POST', route: '/indexes/catalog/search', body: { q: 'visible', attributesToRetrieve: ['id'] } }).body.hits, [
    { id: 'punctuation', _formatted: { id: 'punctuation', body: '!!!' } },
  ]);
  assert.deepEqual(json({ emulator, method: 'POST', route: '/indexes/catalog/search', body: { q: 'one', attributesToRetrieve: ['id'] } }).body.hits, [
    { id: 'long', _formatted: { id: 'long', body: '<em>one</em> two three four five six seven eight nine ten…' } },
  ]);
});
