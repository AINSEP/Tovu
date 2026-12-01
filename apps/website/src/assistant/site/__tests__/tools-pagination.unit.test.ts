import assert from "node:assert/strict";
import test from "node:test";
import Ajv from "ajv";
import type { PostRecord } from "@jini-ai/cms/posts/post";
import { InMemoryPostRepo, listPublishedPosts } from "#src/features/post/index";
import { builtinVisitorToolsCatalog } from "#src/server/runtime/composition/visitor-tools-management";
import { EMPTY_VISITOR_TOOL_POLICY, parseVisitorToolPolicy } from "../../../contracts/site-assistant/visitor-tools.js";
import { createSiteCapabilityRegistry, type SiteCapabilityOutcome } from "../capability-registry.js";
import { createSiteAssistantTools, type PublicEntrySummary, type SiteAssistantToolDeps } from "../tools.js";
import type { VisitorExecutionPorts } from "../visitor-executor.js";
import { anonymousMemberAccess } from "./member-access.fixture.js";
import { confirmationFixture } from "./visitor-confirmations.fixture.js";

function entry({ slug, ...overrides }: Partial<PostRecord> & { slug: string }, _optional = {}): PostRecord {
  return { id: `internal-${slug}`, workspaceId: "ws", slug, title: slug, status: "published", kind: "post",
    bodyFormat: "doc", bodyHtml: null, bodyJson: { text: "private body field" }, updatedAt: "2026-01-01", version: 1,
    ext: { internal: "private extension" }, ...overrides };
}

function fixture({ rows, maxResults }: { rows: PostRecord[]; maxResults?: number }, _optional = {}) {
  const postRepo = new InMemoryPostRepo({}, { initialRows: rows });
  const deps: SiteAssistantToolDeps = { postRepo, workspaceId: "ws", listPublishedPosts, maxResults, memberAccess: anonymousMemberAccess() };
  // Recreate the tool/registry for each request: a cursor must survive the production request lifetime.
  return { deps, postRepo, tools: (_required = {}, _optional = {}) => createSiteAssistantTools(deps), registry: ({ visitorExecution }: { visitorExecution?: VisitorExecutionPorts }, _optional = {}) =>
    createSiteCapabilityRegistry(deps, { visitorExecution }) };
}

interface SearchPage {
  entries: readonly PublicEntrySummary[];
  nextCursor: string | null;
  truncated: boolean;
  more?: string;
}

function page({ outcome }: { outcome: SiteCapabilityOutcome }, _optional = {}): SearchPage {
  assert.equal(outcome.kind, "ok");
  assert.ok("result" in outcome && outcome.result && typeof outcome.result === "object");
  const result = outcome.result as SearchPage;
  assert.ok(Array.isArray(result.entries));
  assert.ok(result.nextCursor === null || typeof result.nextCursor === "string", "every page reports continuation explicitly");
  assert.equal(result.truncated, result.nextCursor !== null);
  return result;
}

function executionPorts(_required = {}, _optional = {}) {
  let policy = EMPTY_VISITOR_TOOL_POLICY, allowed = true, charges = 0, ids = 0;
  const ports: VisitorExecutionPorts = { initialPolicy: policy, readPolicy: async () => policy,
    budgets: { charge: async () => { charges++; return allowed; } }, workspaceId: "ws", runId: "run", ip: "ip",
    clock: { nowMs: () => 0, nowIso: () => "2026-01-01T00:00:00.000Z" }, ids: { newId: () => `attempt-${++ids}` },
    sink: { append: async () => {} }, reportError: ({ error }) => assert.fail(String(error)) };
  return { ports, charges: () => charges, denyBudget: () => { allowed = false; }, disable: () => {
    policy = parseVisitorToolPolicy({ value: { version: 1, tools: { search_published_entries: { mode: "off" } } } });
  } };
}

const invocation = { name: "search_published_entries", caller: "anonymous-visitor" as const };

test("visitor search traverses every public entry once across request lifetimes with bounded summaries", async () => {
  const visible = Array.from({ length: 45 }, (_, index) => entry({ slug: `entry-${String(index).padStart(2, "0")}`, kind: index % 2 ? "page" : "post" }));
  const f = fixture({ rows: [...visible].reverse().concat([
    entry({ slug: "entry-draft", status: "draft" }), entry({ slug: "entry-trash", deletedAt: "2026-01-02" }),
    entry({ slug: "entry-members", memberAccessJson: '{"visibility":"members"}' }),
    entry({ slug: "entry-private", memberAccessJson: '{"visibility":"private"}' }),
    entry({ slug: "entry-broken", memberAccessJson: "{" }), entry({ slug: "entry-foreign", workspaceId: "other" }),
  ]) });
  const all: PublicEntrySummary[] = [], sizes: number[] = [];
  let cursor: string | null = null;
  do {
    const result = page({ outcome: await f.registry({}).invoke({ ...invocation, input: cursor ? { cursor } : {} }) });
    all.push(...result.entries);
    sizes.push(result.entries.length);
    assert.ok(sizes.length <= 3, "continuation must advance and terminate");
    for (const summary of result.entries) assert.deepEqual(Object.keys(summary).sort(), ["slug", "title", "type", "updatedAt"]);
    if (result.nextCursor) {
      assert.match(result.more!, /of 45 matching published entries/);
      assert.match(result.more!, /call search_published_entries again with the same filters and cursor set to nextCursor/);
      assert.deepEqual(JSON.parse(Buffer.from(result.nextCursor, "base64url").toString("utf8")), [result.entries.at(-1)!.slug]);
    } else assert.equal("more" in result, false);
    assert.doesNotMatch(JSON.stringify(result), /internal-|private body field|private extension|entry-(draft|trash|members|private|broken|foreign)/);
    cursor = result.nextCursor;
  } while (cursor);
  assert.deepEqual(sizes, [20, 20, 5]);
  assert.deepEqual(all.map(item => item.slug), visible.map(item => item.slug));
});

test("search continuation applies the same normalized query before each page and honors the host ceiling", async () => {
  const f = fixture({ maxResults: 2, rows: [entry({ slug: "a-unrelated" }), entry({ slug: "b-first", title: "NEEDLE first" }),
    entry({ slug: "c-needle" }), entry({ slug: "d-last", title: "Needle last" }), entry({ slug: "e-needle-draft", status: "draft" })] });
  const first = page({ outcome: await f.registry({}).invoke({ ...invocation, input: { query: "  NeEdLe  ", limit: 1000 } }) });
  assert.deepEqual(first.entries.map(item => item.slug), ["b-first", "c-needle"]);
  assert.match(first.more!, /Showing 2 of 3 matching published entries/);
  const last = page({ outcome: await f.registry({}).invoke({ ...invocation, input: { query: "needle", cursor: first.nextCursor } }) });
  assert.deepEqual(last, { entries: [{ slug: "d-last", title: "Needle last", type: "post", updatedAt: "2026-01-01" }], truncated: false, nextCursor: null });
});

test("a removed page boundary and newly hidden entries cannot restart or leak through continuation", async () => {
  const rows = ["a", "b", "c", "d", "e", "f"].map(slug => entry({ slug }));
  const f = fixture({ rows, maxResults: 2 });
  const first = page({ outcome: await f.registry({}).invoke({ ...invocation, input: {} }) });
  assert.deepEqual(first.entries.map(item => item.slug), ["a", "b"]);
  // The boundary no longer appears in the anonymous read; continue by position, never row lookup.
  await f.postRepo.save({ ...rows[1]!, deletedAt: "2026-01-02" });
  await f.postRepo.save({ ...rows[2]!, memberAccessJson: '{"visibility":"members"}' });
  await f.postRepo.save({ ...rows[3]!, status: "draft" });
  await f.postRepo.save({ ...rows[4]!, deletedAt: "2026-01-02" });
  const last = page({ outcome: await f.registry({}).invoke({ ...invocation, input: { cursor: first.nextCursor } }) });
  assert.deepEqual(last.entries.map(item => item.slug), ["f"]);
  assert.equal(last.nextCursor, null);
  assert.equal(last.truncated, false);
});

test("malformed cursors are refused without restarting the catalog or reading posts", async () => {
  const f = fixture({ rows: [] });
  const tools = createSiteAssistantTools({ ...f.deps, listPublishedPosts: async () => assert.fail("unexpected catalog read") });
  const encode = ({ value }: { value: unknown }, _optional = {}) => Buffer.from(JSON.stringify(value)).toString("base64url");
  for (const cursor of ["", 1, {}, "%%%", encode({ value: { slug: "a" } }), encode({ value: [1] }), encode({ value: ["a", "b"] })]) {
    await assert.rejects(tools.search_published_entries({ cursor }), { name: "ToolInputError", message: /cursor/ }, JSON.stringify(cursor));
  }
});

test("an empty or exact-boundary result is complete and has no continuation advice", async () => {
  for (const rows of [[], [entry({ slug: "a" }), entry({ slug: "b" })]]) {
    const f = fixture({ rows, maxResults: 2 });
    const result = page({ outcome: await f.registry({}).invoke({ ...invocation, input: {} }) });
    assert.deepEqual(result.entries.map(item => item.slug), rows.map(item => item.slug));
    assert.equal(result.truncated, false);
    assert.equal(result.nextCursor, null);
    assert.equal("more" in result, false);
  }
});

test("the visitor schema and management catalog teach continuation using the real returned cursor", async () => {
  const f = fixture({ rows: [entry({ slug: "a" }), entry({ slug: "b" })], maxResults: 1 });
  const registry = f.registry({});
  const schema = registry.schemas.find(tool => tool.name === invocation.name)!;
  const validate = new Ajv().compile(schema.parameters);
  const first = page({ outcome: await registry.invoke({ ...invocation, input: {} }) });
  assert.equal(validate({ query: "", cursor: first.nextCursor }), true);
  for (const cursor of [42, {}, ""]) assert.equal(validate({ cursor }), false);
  assert.match(schema.description, /nextCursor/);
  assert.match(schema.description, /same query/);
  assert.doesNotMatch(schema.description, /narrow the search|list everything/i);
  assert.equal(builtinVisitorToolsCatalog({}).find(tool => tool.id === invocation.name)?.description, schema.description);
});

test("a search cursor cannot bypass a later Off policy or exhausted quota", async () => {
  for (const refusal of ["off", "quota"] as const) {
    const f = fixture({ rows: [entry({ slug: "a" }), entry({ slug: "b" })], maxResults: 1 });
    const execution = executionPorts();
    const registry = f.registry({ visitorExecution: execution.ports });
    const first = page({ outcome: await registry.invoke({ ...invocation, input: {} }) });
    assert.ok(first.nextCursor);
    if (refusal === "off") execution.disable();
    else execution.denyBudget();
    assert.deepEqual(await registry.invoke({ ...invocation, input: { cursor: first.nextCursor } }),
      { kind: "refused", reason: "I can't help with that request here." });
    assert.equal(execution.charges(), refusal === "off" ? 1 : 2);
  }
});

test("continuation calls each consume the existing four-attempt visitor turn budget", async () => {
  const f = fixture({ rows: ["a", "b", "c", "d", "e"].map(slug => entry({ slug })), maxResults: 1 });
  const execution = executionPorts();
  const registry = f.registry({ visitorExecution: execution.ports });
  let cursor: string | null = null;
  for (const slug of ["a", "b", "c", "d"]) {
    const result = page({ outcome: await registry.invoke({ ...invocation, input: cursor ? { cursor } : {} }) });
    assert.deepEqual(result.entries.map(item => item.slug), [slug]);
    assert.ok(result.nextCursor);
    cursor = result.nextCursor;
  }
  assert.deepEqual(await registry.invoke({ ...invocation, input: { cursor } }), { kind: "refused", reason: "I can't help with that request here." });
  assert.equal(execution.charges(), 4);
});

test("Ask continuation requires a fresh visitor Allow and cancellation reveals no next-page entries", async t => {
  const f = fixture({ rows: [entry({ slug: "a" }), entry({ slug: "b" })], maxResults: 1 });
  const confirmation = confirmationFixture();
  t.after(() => { confirmation.abort.abort(); });
  const policy = parseVisitorToolPolicy({ value: { version: 1, tools: { search_published_entries: { mode: "ask" } } } });
  const execution = executionPorts();
  const registry = f.registry({ visitorExecution: { ...execution.ports, initialPolicy: policy, readPolicy: async () => policy,
    readSnapshot: async () => ({ policy, revision: "1" }), signal: confirmation.abort.signal, clock: confirmation.clock,
    confirmation: { ...confirmation.confirmations, emit: confirmation.request.emit } } });
  const pendingFirst = registry.invoke({ ...invocation, input: {} });
  await confirmation.waitForDirectives(1);
  const firstCard = confirmation.directives[0]!;
  assert.equal(await confirmation.confirmations.confirm({ challengeId: firstCard.challengeId, allow: true }), true);
  const first = page({ outcome: await pendingFirst });
  assert.deepEqual(first.entries.map(item => item.slug), ["a"]);
  assert.ok(first.nextCursor);
  const pendingNext = registry.invoke({ ...invocation, input: { cursor: first.nextCursor } });
  await confirmation.waitForDirectives(2);
  const nextCard = confirmation.directives[1]!;
  assert.notEqual(nextCard.challengeId, firstCard.challengeId);
  assert.equal(await confirmation.confirmations.confirm({ challengeId: firstCard.challengeId, allow: true }), false);
  assert.equal(await confirmation.confirmations.confirm({ challengeId: nextCard.challengeId, allow: false }), true);
  assert.deepEqual(await pendingNext, { kind: "refused", reason: "I can't help with that request here." });
  assert.equal(confirmation.exchanges.size(), 0);
});

test("direct tools continue the same public search from a cursor created by another instance", async () => {
  const f = fixture({ maxResults: 1, rows: [entry({ slug: "c-needle" }),
    entry({ slug: "a-needle" }), entry({ slug: "b-other" }), entry({ slug: "d-needle", status: "draft" })] });
  const first = await f.tools().search_published_entries({ query: " NEEDLE " });
  assert.deepEqual(first.entries, [{ slug: "a-needle", title: "a-needle", type: "post", updatedAt: "2026-01-01" }]);
  assert.ok(typeof first.nextCursor === "string");
  assert.equal(first.truncated, true);
  const last = await f.tools().search_published_entries({ query: "needle", cursor: first.nextCursor });
  assert.deepEqual(last, { entries: [{ slug: "c-needle", title: "c-needle", type: "post", updatedAt: "2026-01-01" }],
    truncated: false, nextCursor: null });
});
