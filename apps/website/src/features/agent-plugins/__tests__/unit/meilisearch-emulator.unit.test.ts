import assert from "node:assert/strict";
import test from "node:test";
import type { HttpRequest } from "@jini-ai/core/primitives";
import { createMeilisearchEmulator, parseFilter } from "../fixtures/meilisearch-emulator.js";

const HOST = "https://emulator.test";
type Answer = { status: number; body: Record<string, unknown> };

function harness(_input: Record<string, never>, optional: { pollsBeforeDone?: number } = {}) {
  const emulator = createMeilisearchEmulator({ host: HOST, apiKey: "fixture-key" }, optional);
  const send = ({ method, route, body, headers = { Authorization: "Bearer fixture-key" } }: {
    method: HttpRequest["method"]; route: string; body?: unknown; headers?: Record<string, string>;
  }, _options: Record<string, never> = {}): Answer => {
    const response = emulator.handle({ request: {
      method, url: `${HOST}${route}`, headers, idleTimeoutMs: 100,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    } });
    return { status: response.status, body: JSON.parse(response.bodyText) as Record<string, unknown> };
  };
  const finish = ({ uid }: { uid: number }, _options: Record<string, never> = {}) => send({ method: "GET", route: `/tasks/${uid}` });
  return { emulator, send, finish };
}

function expectFault({ answer, status, code, type = "invalid_request" }: {
  answer: Answer; status: number; code: string; type?: string;
}, _options: Record<string, never> = {}): void {
  assert.deepEqual(answer, { status, body: {
    message: `emulated ${code}`, code, type, link: `https://docs.meilisearch.com/errors#${code}`,
  } });
}

test("emulator rejects wrong origins, credentials, routes and missing tasks without queuing writes", () => {
  const h = harness({});
  assert.throws(() => h.emulator.handle({ request: {
    method: "POST", url: "https://emulator.test.evil/indexes", headers: { Authorization: "Bearer fixture-key" }, idleTimeoutMs: 100,
  } }), { name: "Error", message: "emulator: request to an unexpected origin https://emulator.test.evil/indexes" });
  const credentials: Record<string, string>[] = [{}, { Authorization: "Bearer wrong" }];
  for (const headers of credentials) {
    expectFault({ answer: h.send({ method: "POST", route: "/indexes", body: { uid: "private" }, headers }), status: 401, code: "invalid_api_key", type: "auth" });
  }
  expectFault({ answer: h.send({ method: "GET", route: "/unknown" }), status: 404, code: "not_found" });
  for (const uid of ["0", "-1", "not-a-number"]) {
    expectFault({ answer: h.send({ method: "GET", route: `/tasks/${uid}` }), status: 404, code: "task_not_found" });
  }
  assert.equal(h.emulator.taskCount(), 0);
  assert.equal(h.emulator.documents("private"), undefined);
});

test("emulator defers writes, runs earlier tasks in order, and never reruns completed tasks", () => {
  const h = harness({}, { pollsBeforeDone: 1 });
  assert.deepEqual(h.send({ method: "POST", route: "/indexes", body: { uid: "articles" } }), {
    status: 202, body: { taskUid: 0, status: "enqueued", enqueuedAt: "2026-10-21T00:00:00Z" },
  });
  h.send({ method: "PATCH", route: "/indexes/articles/settings", body: { filterableAttributes: ["locale"] } });
  h.send({ method: "POST", route: "/indexes/articles/documents?primaryKey=id", body: [{ id: "one", locale: "en", title: "First" }] });
  assert.equal(h.emulator.documents("articles"), undefined);
  assert.deepEqual(h.finish({ uid: 2 }), { status: 200, body: { uid: 2, status: "processing" } });
  assert.equal(h.emulator.documents("articles"), undefined);
  assert.deepEqual(h.finish({ uid: 2 }), { status: 200, body: { uid: 2, status: "succeeded" } });
  assert.deepEqual(h.emulator.documents("articles"), [{ id: "one", locale: "en", title: "First" }]);
  assert.deepEqual(h.finish({ uid: 2 }), { status: 200, body: { uid: 2, status: "succeeded" } });
  assert.deepEqual(h.send({ method: "POST", route: "/indexes/articles/documents/fetch", body: { filter: 'locale = "en"' } }).body.results,
    [{ id: "one", locale: "en", title: "First" }]);
  h.send({ method: "POST", route: "/indexes", body: { uid: "articles" } });
  h.finish({ uid: 3 });
  assert.deepEqual(h.finish({ uid: 3 }), { status: 200, body: {
    uid: 3, status: "failed", error: { message: "emulated", code: "index_already_exists", type: "invalid_request" },
  } });
  assert.deepEqual(h.emulator.documents("articles"), [{ id: "one", locale: "en", title: "First" }]);
});

test("polling an earlier completed task never demotes or reruns its terminal result", () => {
  const h = harness({}, { pollsBeforeDone: 1 });
  h.send({ method: "POST", route: "/indexes", body: { uid: "articles" } });
  h.send({ method: "PATCH", route: "/indexes/articles/settings" });
  assert.deepEqual(h.finish({ uid: 1 }).body, { uid: 1, status: "processing" });
  assert.deepEqual(h.finish({ uid: 1 }).body, { uid: 1, status: "succeeded" });
  // Polling task 1 already completed task 0. Its own first poll must preserve that result.
  assert.deepEqual(h.finish({ uid: 0 }).body, { uid: 0, status: "succeeded" });
  assert.deepEqual(h.finish({ uid: 0 }).body, { uid: 0, status: "succeeded" });
  assert.deepEqual(h.emulator.documents("articles"), []);
});

test("task listings are newest first and independently filter by index, status and limit", () => {
  const h = harness({});
  h.send({ method: "POST", route: "/indexes", body: { uid: "alpha" } });
  h.send({ method: "POST", route: "/indexes", body: { uid: "beta" } });
  h.send({ method: "POST", route: "/indexes", body: { uid: "alpha" } });
  h.finish({ uid: 2 });
  h.send({ method: "DELETE", route: "/indexes/beta" });
  assert.deepEqual(h.send({ method: "GET", route: "/tasks" }), { status: 200, body: {
    results: [{ uid: 3, indexUid: "beta", status: "enqueued" }, { uid: 2, indexUid: "alpha", status: "failed" },
      { uid: 1, indexUid: "beta", status: "succeeded" }, { uid: 0, indexUid: "alpha", status: "succeeded" }], limit: 20, total: 4,
  } });
  assert.deepEqual(h.send({ method: "GET", route: "/tasks?indexUids=alpha&limit=1" }).body,
    { results: [{ uid: 2, indexUid: "alpha", status: "failed" }], limit: 1, total: 2 });
  assert.deepEqual(h.send({ method: "GET", route: "/tasks?statuses=succeeded" }).body,
    { results: [{ uid: 1, indexUid: "beta", status: "succeeded" }, { uid: 0, indexUid: "alpha", status: "succeeded" }], limit: 20, total: 2 });
  assert.deepEqual(h.send({ method: "GET", route: "/tasks?indexUids=beta&statuses=failed,enqueued" }).body,
    { results: [{ uid: 3, indexUid: "beta", status: "enqueued" }], limit: 20, total: 1 });
  assert.equal(h.emulator.taskCount(), 4);
});

test("index validation refuses empty, malformed and overlong ids while accepting the length boundary", () => {
  const h = harness({});
  for (const body of [undefined, {}, { uid: "" }, { uid: "bad/id" }, { uid: "a".repeat(401) }]) {
    expectFault({ answer: h.send({ method: "POST", route: "/indexes", body }), status: 400, code: "invalid_index_uid" });
  }
  assert.equal(h.emulator.taskCount(), 0);
  for (const uid of ["a", "a".repeat(399), "a".repeat(400)]) {
    assert.equal(h.send({ method: "POST", route: "/indexes", body: { uid } }).status, 202);
  }
  h.finish({ uid: 2 });
  assert.deepEqual(h.emulator.documents("a".repeat(400)), []);
  assert.equal(h.emulator.taskCount(), 3);
});

test("document writes require the id primary key and an array before accepting a task", () => {
  const h = harness({});
  expectFault({ answer: h.send({ method: "POST", route: "/indexes/a/documents", body: [] }), status: 400, code: "missing_primary_key" });
  for (const body of [undefined, null, {}, "documents"]) {
    expectFault({ answer: h.send({ method: "POST", route: "/indexes/a/documents?primaryKey=id", body }), status: 400, code: "malformed_payload" });
  }
  assert.equal(h.emulator.taskCount(), 0);
  assert.equal(h.emulator.documents("a"), undefined);
});

test("an invalid id anywhere in a batch fails the entire task without partially replacing documents", () => {
  for (const badId of [undefined, 12, "", "bad/id", "a".repeat(512)]) {
    for (const position of [0, 1, 2]) {
      const h = harness({});
      h.send({ method: "POST", route: "/indexes/a/documents?primaryKey=id", body: [{ id: "kept", title: "original" }] });
      h.finish({ uid: 0 });
      const batch: Record<string, unknown>[] = [{ id: "kept", title: "changed" }, { id: "two" }, { id: "three" }];
      batch.splice(position, 0, { id: badId, title: "invalid" });
      assert.equal(h.send({ method: "POST", route: "/indexes/a/documents?primaryKey=id", body: batch }).status, 202);
      assert.deepEqual(h.finish({ uid: 1 }).body, { uid: 1, status: "failed", error: { message: "emulated", code: "invalid_document_id", type: "invalid_request" } });
      assert.deepEqual(h.emulator.documents("a"), [{ id: "kept", title: "original" }]);
    }
  }
});

test("processed document writes replace whole records and index deletion is deferred and repeatable", () => {
  const h = harness({});
  h.send({ method: "POST", route: "/indexes/a/documents?primaryKey=id", body: [{ id: "one", title: "old", obsolete: "remove" }, { id: "two" }] });
  h.finish({ uid: 0 });
  h.send({ method: "POST", route: "/indexes/a/documents?primaryKey=id", body: [{ id: "one", title: "new" }, { id: "a".repeat(511) }] });
  assert.deepEqual(h.emulator.documents("a"), [{ id: "one", title: "old", obsolete: "remove" }, { id: "two" }]);
  h.finish({ uid: 1 });
  assert.deepEqual(h.emulator.documents("a"), [{ id: "one", title: "new" }, { id: "two" }, { id: "a".repeat(511) }]);
  h.send({ method: "DELETE", route: "/indexes/a" });
  assert.equal(h.emulator.documents("a")?.length, 3);
  assert.deepEqual(h.finish({ uid: 2 }).body, { uid: 2, status: "succeeded" });
  assert.equal(h.emulator.documents("a"), undefined);
  h.send({ method: "DELETE", route: "/indexes/a" });
  assert.deepEqual(h.finish({ uid: 3 }).body, { uid: 3, status: "failed", error: { message: "emulated", code: "index_not_found", type: "invalid_request" } });
});

test("filter parsing preserves escaped strings, lists, numeric and boolean literals across AND clauses", () => {
  assert.deepEqual(parseFilter('locale = "en" AND tags IN ["a", "b"] AND count = -2.5 AND public = true AND archived = false   '), [
    { attribute: "locale", values: ["en"] }, { attribute: "tags", values: ["a", "b"] },
    { attribute: "count", values: ["-2.5"] }, { attribute: "public", values: ["true"] }, { attribute: "archived", values: ["false"] },
  ]);
  assert.deepEqual(parseFilter(String.raw`label = "say \"hello\" at c:\\tmp"`), [{ attribute: "label", values: ['say "hello" at c:\\tmp'] }]);
  assert.deepEqual(parseFilter("id IN []"), [{ attribute: "id", values: [] }]);
});

for (const filter of ["", " ", "@", "2 = 1", "id", "id != 1", "id =", "id = ,", "id = word", 'id = "unterminated', "id IN", "id IN 1", "id IN [", "id IN [word]", "id IN [1 2]", "id IN [1,", "id = 1 OR id = 2", "id = 1 AND", "id = 1 !"]) {
  test(`filter parser rejects malformed input ${JSON.stringify(filter)}`, () => {
    assert.equal(parseFilter(filter), undefined);
  });
}

test("fetch and search reject missing indexes and filters whose grammar or attributes are invalid", () => {
  const h = harness({});
  for (const endpoint of ["documents/fetch", "search"]) {
    expectFault({ answer: h.send({ method: "POST", route: `/indexes/missing/${endpoint}` }), status: 404, code: "index_not_found" });
  }
  h.send({ method: "PATCH", route: "/indexes/a/settings", body: { filterableAttributes: ["locale"] } });
  h.finish({ uid: 0 });
  for (const [endpoint, code] of [["documents/fetch", "invalid_document_filter"], ["search", "invalid_search_filter"]]) {
    for (const filter of [false, [], {}, "locale =", 'secret = "en"', 'locale = "en" AND secret = "en"']) {
      expectFault({ answer: h.send({ method: "POST", route: `/indexes/a/${endpoint}`, body: { filter } }), status: 400, code: code! });
    }
  }
});

test("fetch applies all clauses to array and scalar values before pagination and field projection", () => {
  const h = harness({});
  h.send({ method: "PATCH", route: "/indexes/a/settings", body: { filterableAttributes: ["tags", "public", "count", "missing"] } });
  h.send({ method: "POST", route: "/indexes/a/documents?primaryKey=id", body: [
    { id: "wrong", tags: ["other"], public: true, count: -2.5 },
    { id: "first", tags: ["other", "red"], public: true, count: -2.5 },
    { id: "second", tags: "blue", public: true, count: -2.5 },
    { id: "private", tags: ["red"], public: false, count: -2.5 },
    { id: "null", tags: null, public: true, count: -2.5 },
    { id: "absent", public: true, count: -2.5 },
  ] });
  h.finish({ uid: 1 });
  const body = { filter: 'tags IN ["red", "blue"] AND public = true AND count = -2.5', offset: 1, limit: 1, fields: ["id", "missing"] };
  assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/documents/fetch", body }), {
    status: 200, body: { results: [{ id: "second" }], offset: 1, limit: 1, total: 2 },
  });
  assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/documents/fetch", body: { filter: 'missing = "x"' } }).body,
    { results: [], offset: 0, limit: 20, total: 0 });
  assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/documents/fetch", body: { fields: ["id"], limit: 1 } }).body,
    { results: [{ id: "wrong" }], offset: 0, limit: 1, total: 6 });
});

test("search ranks exact and prefix matches ahead of typos with stable ties and explicit projections", () => {
  const h = harness({});
  h.send({ method: "POST", route: "/indexes/a/documents?primaryKey=id", body: [
    { id: "typo", title: "orcharx", body: "" }, { id: "exact", title: "orchard", body: "---" },
    { id: "prefix", title: "orchards" }, { id: "no", title: "pear" },
  ] });
  h.finish({ uid: 0 });
  const query = { q: "orchard", attributesToRetrieve: ["id", "absent"], showRankingScore: true };
  assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/search", body: query }), { status: 200, body: {
    hits: [
      { id: "exact", _formatted: { id: "exact", body: "---" }, _rankingScore: 1 },
      { id: "prefix", _formatted: { id: "prefix", body: "" }, _rankingScore: 1 },
      { id: "typo", _formatted: { id: "typo", body: "" }, _rankingScore: 0.5 },
    ], query: "orchard", offset: 0, limit: 20, estimatedTotalHits: 3, processingTimeMs: 0,
  } });
  assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/search", body: { ...query, offset: 1, limit: 1 } }).body, {
    hits: [{ id: "prefix", _formatted: { id: "prefix", body: "" }, _rankingScore: 1 }],
    query: "orchard", offset: 1, limit: 1, estimatedTotalHits: 3, processingTimeMs: 0,
  });
});

for (const { query, title, score } of [
  { query: "pear", title: "bear", score: 0 },
  { query: "pears", title: "bears", score: 0.5 },
  { query: "abcdefgh", title: "abxxefgh", score: 0 },
  { query: "abcdefghi", title: "abxxefghi", score: 0.5 },
  { query: "plan apples", title: "planet apples", score: 0 },
  { query: "planet app", title: "planet apples", score: 1 },
  { query: "planet absent", title: "planet apples", score: 0 },
]) {
  test(`search typo and last-word prefix contract: ${JSON.stringify(query)} against ${JSON.stringify(title)}`, () => {
    const h = harness({});
    h.send({ method: "POST", route: "/indexes/a/documents?primaryKey=id", body: [{ id: "one", title }] });
    h.finish({ uid: 0 });
    assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/search", body: {
      q: query, showRankingScore: true, attributesToRetrieve: ["id"],
    } }).body, {
      hits: score === 0 ? [] : [{ id: "one", _formatted: { id: "one", body: "" }, _rankingScore: score }],
      query, offset: 0, limit: 20, estimatedTotalHits: score === 0 ? 0 : 1, processingTimeMs: 0,
    });
  });
}

test("search uses configured attributes and filters, retaining settings on an empty settings patch", () => {
  const h = harness({});
  h.send({ method: "PATCH", route: "/indexes/a/settings", body: { searchableAttributes: ["title"], filterableAttributes: ["public"] } });
  h.send({ method: "PATCH", route: "/indexes/a/settings" });
  h.send({ method: "POST", route: "/indexes/a/documents?primaryKey=id", body: [
    { id: "public", title: "Apple", body: "hidden", public: true },
    { id: "private", title: "Apple", body: "hidden", public: false },
  ] });
  h.finish({ uid: 2 });
  assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/search", body: { q: "hidden" } }).body.hits, []);
  assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/search", body: { q: "app", filter: "public = true" } }).body.hits,
    [{ id: "public", title: "Apple", body: "hidden", public: true,
      _formatted: { id: "public", title: "Apple", body: "hidden", public: true } }]);
});

test("search crops around the first hit, highlights matching words, and preserves punctuation inside the crop", () => {
  const h = harness({});
  h.send({ method: "POST", route: "/indexes/a/documents?primaryKey=id", body: [
    { id: "one", body: "zero one two three APPLE, pear six seven eight nine ten eleven" },
  ] });
  h.finish({ uid: 0 });
  assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/search", body: {
    q: "apple", cropLength: 4, highlightPreTag: "<mark>", highlightPostTag: "</mark>", attributesToRetrieve: ["id"],
  } }).body.hits, [{ id: "one", _formatted: { id: "one", body: "…two three <mark>APPLE</mark>, pear…" } }]);
  assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/search", body: { q: "eleven", cropLength: 3, attributesToRetrieve: ["id"] } }).body.hits,
    [{ id: "one", _formatted: { id: "one", body: "…nine ten <em>eleven</em>" } }]);
  assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/search", body: { q: "zero", cropLength: 2, attributesToRetrieve: ["id"] } }).body.hits,
    [{ id: "one", _formatted: { id: "one", body: "<em>zero</em> one…" } }]);
});

test("an empty or punctuation-only query returns insertion order with default cropping and no score field", () => {
  const h = harness({});
  h.send({ method: "POST", route: "/indexes/a/documents?primaryKey=id", body: [
    { id: "first", body: "one two three four five six seven eight nine ten eleven" },
    { id: "second", body: "!?" },
  ] });
  h.finish({ uid: 0 });
  for (const body of [undefined, { q: "!!!" }]) {
    assert.deepEqual(h.send({ method: "POST", route: "/indexes/a/search", body }).body, {
      hits: [
        { id: "first", body: "one two three four five six seven eight nine ten eleven",
          _formatted: { id: "first", body: "one two three four five six seven eight nine ten…" } },
        { id: "second", body: "!?", _formatted: { id: "second", body: "!?" } },
      ], query: body === undefined ? "" : "!!!", offset: 0, limit: 20, estimatedTotalHits: 2, processingTimeMs: 0,
    });
  }
});
