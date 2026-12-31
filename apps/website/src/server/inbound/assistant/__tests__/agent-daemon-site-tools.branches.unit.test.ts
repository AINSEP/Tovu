import assert from "node:assert/strict";
import test from "node:test";
import { createToolRegistry } from "@jini-ai/core";
import { createDaemonSiteTools } from "../agent-daemon-site-tools.js";

/**
 * @file Fail-closed and stale-reply branches of the daemon's site tool host not pinned by
 * `agent-daemon-site-tools.unit.test.ts`: a run whose catalog has not arrived yet, an older catalog
 * reply landing after a newer one, a refused or orphaned plugin preparation, and audited discovery.
 * The site is a fake `fetch` keyed by path; every reply is held until the test releases it.
 */

type Held = { path: string; release: (response: Response) => void };

function heldSite() {
  const held: Held[] = [];
  const fetch = (input: string | URL | Request) => new Promise<Response>(resolve => {
    held.push({ path: new URL(String(input)).pathname, release: resolve });
  });
  const host = (audit?: { sink: { append(event: unknown): Promise<void> }; workspaceId: string }) => createDaemonSiteTools({
    baseUrl: "https://site.example", token: "private", localRegistry: createToolRegistry({}), contextFor: () => ({}),
    ...(audit ? { audit: audit as never } : {}),
  }, { fetch: fetch as typeof globalThis.fetch });
  const nextTick = () => new Promise(resolve => setImmediate(resolve));
  return { held, host, nextTick };
}

test("while a run's catalog is still loading, listing and searching its tools refuse instead of serving nothing", async () => {
  const { held, host, nextTick } = heldSite();
  const site = host();
  const starting = site.start({ runId: "loading", principalId: "member" });
  await nextTick();
  assert.equal(held[0]?.path, "/internal/tool-catalog");
  assert.throws(() => site.withRun({ runId: "loading", fn: () => site.registry.list({}) }), { message: "site tool catalog is unavailable" });
  assert.throws(() => site.withRun({ runId: "loading", fn: () => site.catalog.search({ query: "read" }) }), { message: "site tool catalog is unavailable" });
  held[0]!.release(Response.json({ tools: [{ id: "member_read", description: "read", readOnly: true }] }));
  await starting;
  assert.deepEqual(site.withRun({ runId: "loading", fn: () => site.registry.list({}).map(tool => tool.id) }), ["member_read"]);
  // Unaudited host: discovery answers from the loaded catalog directly.
  assert.deepEqual(site.withRun({ runId: "loading", fn: () => site.catalog.search({ query: "read" }).map(hit => hit.id) }), ["member_read"]);
});

test("an older start's catalog arriving after a newer one for the same person is discarded", async () => {
  const { held, host, nextTick } = heldSite();
  const site = host();
  const older = site.start({ runId: "older", principalId: "member" });
  const newer = site.start({ runId: "newer", principalId: "member" });
  await nextTick();
  assert.equal(held.length, 2);
  held[1]!.release(Response.json({ tools: [{ id: "newer_tool", description: "new", readOnly: true }] }));
  await newer;
  held[0]!.release(Response.json({ tools: [{ id: "older_tool", description: "old", readOnly: true }] }));
  await older;
  assert.deepEqual(site.withRun({ runId: "older", fn: () => site.registry.list({}).map(tool => tool.id) }), ["newer_tool"]);
  assert.deepEqual(site.withRun({ runId: "newer", fn: () => site.registry.list({}).map(tool => tool.id) }), ["newer_tool"]);
});

test("an API-key run cannot borrow a concurrent signed-in run's tool catalog", async () => {
  const { held, host, nextTick } = heldSite();
  const site = host();
  const session = site.start({ runId: "session", principalId: "member" });
  const api = site.start({ runId: "api", principalId: "member" });
  await nextTick();
  held[0]?.release(Response.json({ tools: [{ id: "identity_api_key_revoke", description: "Revoke a key" }] }));
  held[1]?.release(Response.json({ tools: [{ id: "ordinary_tool", description: "Read the site" }] }));
  await Promise.all([session, api]);
  const ids = (runId: string) => site.withRun({ runId, fn: () => site.registry.list({}).map(tool => tool.id) });
  assert.deepEqual(ids("session"), ["identity_api_key_revoke"], "the signed-in run keeps its own roster");
  assert.deepEqual(ids("api"), ["ordinary_tool"], "the API-key run cannot discover session-only commands");
});

async function startedSite() {
  const fixture = heldSite();
  const site = fixture.host();
  const starting = site.start({ runId: "live", principalId: "member" });
  await fixture.nextTick();
  fixture.held[0]!.release(Response.json({ tools: [] }));
  await starting;
  return { ...fixture, site };
}

test("a plugin preparation the site refuses fails the run's preparation", async () => {
  const { held, site, nextTick } = await startedSite();
  const preparing = site.preflight({ runId: "live" });
  await nextTick();
  assert.equal(held[1]?.path, "/internal/agent-plugin-preflight");
  held[1]!.release(Response.json({ code: "NOT_READY", message: "plugins are still loading" }, { status: 503 }));
  await assert.rejects(preparing, { message: "site plugin preparation is unavailable (503): NOT_READY: plugins are still loading" });
});

test("a plugin preparation whose run ended while it was in flight is refused even when the site answered", async () => {
  const { held, site, nextTick } = await startedSite();
  const preparing = site.preflight({ runId: "live" });
  await nextTick();
  site.finish({ runId: "live" });
  held[1]!.release(Response.json({ prefix: "late guidance", refusalPrefix: "", pluginIds: [] }));
  await assert.rejects(preparing, { message: "a live run is required for site discovery" });
});

test("audited discovery records each search with the run, person and workspace", async () => {
  const events: Array<Record<string, unknown>> = [];
  const fixture = heldSite();
  const site = fixture.host({ sink: { append: async (event: unknown) => { events.push(event as Record<string, unknown>); } }, workspaceId: "ws-audit" });
  const starting = site.start({ runId: "audited", principalId: "member" });
  await fixture.nextTick();
  fixture.held[0]!.release(Response.json({ tools: [{ id: "member_records_read", description: "read distinctive record", readOnly: true }] }));
  await starting;
  const hits = site.withRun({ runId: "audited", fn: () => site.catalog.search({ query: "distinctive" }) });
  assert.deepEqual(hits.map(hit => hit.id), ["member_records_read"]);
  await fixture.nextTick();
  assert.equal(events.length, 1);
  assert.equal(events[0]?.workspaceId, "ws-audit");
  assert.equal(events[0]?.runId, "audited");
  assert.equal(events[0]?.principalId, "member");
});

test("a describe the model asks for is recorded, but the server's own start-up read of the same tool is not", async () => {
  const events: Array<Record<string, unknown>> = [];
  const fixture = heldSite();
  const site = fixture.host({ sink: { append: async (event: unknown) => { events.push(event as Record<string, unknown>); } }, workspaceId: "ws-audit" });
  const starting = site.start({ runId: "audited", principalId: "member" });
  await fixture.nextTick();
  fixture.held[0]!.release(Response.json({ tools: [{ id: "member_records_read", description: "read distinctive record", readOnly: true }] }));
  await starting;

  const startup = site.withRun({ runId: "audited", fn: () => site.catalog.describeForStartup({ id: "member_records_read" }) });
  await fixture.nextTick();
  assert.equal(startup?.id, "member_records_read");
  assert.equal(events.length, 0, "the server's start-up read is not a tool call");

  const asked = site.withRun({ runId: "audited", fn: () => site.catalog.describe({ id: "member_records_read" }) });
  await fixture.nextTick();
  assert.equal(asked?.id, "member_records_read");
  assert.equal(events.length, 1);
  assert.equal(events[0]?.toolId, "describe_tool");
});

test("both describe reads hand the caller's allowed tool ids on, so a family overview lists only those", async () => {
  const fixture = heldSite();
  const site = fixture.host();
  const starting = site.start({ runId: "live", principalId: "member" });
  await fixture.nextTick();
  fixture.held[0]!.release(Response.json({ tools: [
    { id: "content_read.allowed", description: "Read the allowed card.", readOnly: true },
    { id: "content_read.hidden", description: "Read the hidden card.", readOnly: true },
  ] }));
  await starting;
  const visibleToolIds = new Set(["content_read.allowed"]);
  for (const read of [site.catalog.describe, site.catalog.describeForStartup]) {
    const overview = site.withRun({ runId: "live", fn: () => read({ id: "content_read" }, { visibleToolIds }) });
    assert.deepEqual(overview?.targetToolIds, ["content_read.allowed"]);
    assert.doesNotMatch(overview?.description ?? "", /content_read\.hidden/);
  }
});

/** Strict wire fake: only the catalog GET and plugin preparation POST belong to this fixture. */
function pluginSite({ reply }: { reply: (body: Record<string, unknown>) => Response | Promise<Response> }, _optional = {}) {
  const sent: Record<string, unknown>[] = [];
  const site = createDaemonSiteTools({ baseUrl: 'https://site.example', token: 'private',
    localRegistry: createToolRegistry({}), contextFor: () => ({}) }, { fetch: async (input, init) => {
    const url = new URL(String(input));
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer private');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    if (url.pathname === '/internal/tool-catalog') {
      assert.equal(url.search, '?runId=live&principalId=member');
      return Response.json({ tools: [] });
    }
    assert.equal(url.href, 'https://site.example/internal/agent-plugin-preflight');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('content-type'), 'application/json');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    return reply(body);
  } });
  return { site, sent };
}

test('both preflight replies keep the refusal reason for a picked plugin', async () => {
  const refused = { prefix: null, refusalPrefix: '', pluginIds: [], pinRefusal: "Agent Plugin 'a' is not installed" };
  const { site } = pluginSite({ reply: body => Response.json(body.op === 'offer' ? { ...refused, offer: null } : refused) });
  await site.start({ runId: 'live', principalId: 'member' });
  try {
    assert.deepEqual(await site.preflight({ runId: 'live' }), refused);
    assert.deepEqual(await site.offerPluginGuidance({ runId: 'live' }), { ...refused, offer: null });
  } finally { site.finish({ runId: 'live' }); }
});

test('offered guidance preserves pins and optional sections without committing them', async () => {
  const offer = { offerId: 'offer-7', fullSections: [{ pluginId: 'optional-b', text: 'B instructions' }],
    fullPrefix: 'B instructions', catalogPrefix: 'B catalog' };
  const prepared = { prefix: 'A pinned', refusalPrefix: 'C refused', pluginIds: ['pinned-a'], offer };
  const { site, sent } = pluginSite({ reply: body => {
    assert.deepEqual(body, { op: 'offer', runId: 'live' });
    return Response.json(prepared);
  } });
  await site.start({ runId: 'live', principalId: 'member' });
  try {
    assert.deepEqual(await site.offerPluginGuidance({ runId: 'live' }), prepared);
    assert.deepEqual(sent, [{ op: 'offer', runId: 'live' }]);
  } finally { site.finish({ runId: 'live' }); }
});

test('a lost guidance receipt is retried once with the same delivered ids', async () => {
  const request = { runId: 'live', offerId: 'offer-7', deliveredIds: Object.freeze(['optional-b', 'optional-c']) };
  let attempts = 0;
  const { site, sent } = pluginSite({ reply: body => {
    assert.deepEqual(body, { op: 'commit', runId: 'live', offerId: 'offer-7', deliveredIds: ['optional-b', 'optional-c'] });
    if (++attempts === 1) throw new Error('receipt lost');
    return Response.json({ pluginIds: ['optional-b', 'optional-c'] });
  } });
  await site.start({ runId: 'live', principalId: 'member' });
  try {
    assert.deepEqual(await site.commitPluginGuidance(request), { pluginIds: ['optional-b', 'optional-c'] });
    assert.deepEqual(sent, [
      { op: 'commit', runId: 'live', offerId: 'offer-7', deliveredIds: ['optional-b', 'optional-c'] },
      { op: 'commit', runId: 'live', offerId: 'offer-7', deliveredIds: ['optional-b', 'optional-c'] },
    ]);
  } finally { site.finish({ runId: 'live' }); }
});

test('a refused guidance commit is never retried', async () => {
  const { site, sent } = pluginSite({ reply: () => new Response('{"error":"the offer expired"}', { status: 503 }) });
  await site.start({ runId: 'live', principalId: 'member' });
  try {
    await assert.rejects(site.commitPluginGuidance({ runId: 'live', offerId: 'offer-7', deliveredIds: [] }),
      { message: 'site plugin guidance could not be recorded (503): the offer expired' });
    assert.deepEqual(sent, [{ op: 'commit', runId: 'live', offerId: 'offer-7', deliveredIds: [] }]);
  } finally { site.finish({ runId: 'live' }); }
});

test('a guidance receipt arriving after its run ends cannot confirm delivery', { timeout: 2_000 }, async () => {
  let release!: (response: Response) => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const { site, sent } = pluginSite({ reply: () => new Promise<Response>(resolve => { release = resolve; entered(); }) });
  await site.start({ runId: 'live', principalId: 'member' });
  const pending = site.commitPluginGuidance({ runId: 'live', offerId: 'offer-7', deliveredIds: ['optional-b'] });
  const rejected = assert.rejects(pending, { message: 'a live run is required for site discovery' });
  try {
    await waiting;
    site.finish({ runId: 'live' });
    release(Response.json({ pluginIds: ['optional-b'] }));
    await rejected;
    assert.deepEqual(sent, [{ op: 'commit', runId: 'live', offerId: 'offer-7', deliveredIds: ['optional-b'] }]);
  } finally {
    release?.(Response.json({ pluginIds: [] }));
    site.finish({ runId: 'live' });
  }
});
