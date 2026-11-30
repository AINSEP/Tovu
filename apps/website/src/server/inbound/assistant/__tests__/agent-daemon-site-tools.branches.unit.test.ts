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
  held[1]!.release(new Response("{}", { status: 503 }));
  await assert.rejects(preparing, { message: "site plugin preparation is unavailable" });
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

async function pluginSite({ reply }: { reply: (required: { attempt: number; signal: AbortSignal | null | undefined }) => Promise<Response> }, _optional = {}) {
  const requests: { method: string | undefined; body: unknown; authorization: string | null; cache: RequestCache | undefined; redirect: RequestRedirect | undefined }[] = [];
  const site = createDaemonSiteTools({ baseUrl: "https://site.example", token: "private", localRegistry: createToolRegistry({}), contextFor: () => ({}) }, {
    fetch: async (input, init) => {
      const url = String(input);
      if (url === "https://site.example/internal/tool-catalog?runId=live&principalId=member") return Response.json({ tools: [] });
      assert.equal(url, "https://site.example/internal/agent-plugin-preflight");
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer private");
      assert.equal(new Headers(init?.headers).get("content-type"), "application/json");
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.redirect, "error");
      requests.push({ method: init?.method, body: JSON.parse(String(init?.body)), authorization: new Headers(init?.headers).get("authorization"), cache: init?.cache, redirect: init?.redirect });
      return reply({ attempt: requests.length, signal: init?.signal });
    },
  });
  await site.start({ runId: "live", principalId: "member" });
  return { site, requests };
}

test("a lost plugin-guidance commit reply is retried once with the identical receipt request", async () => {
  const { site, requests } = await pluginSite({ reply: async ({ attempt }) => {
    if (attempt === 1) throw new Error("receipt reply lost");
    return Response.json({ pluginIds: ["theme", "brand"] });
  } });
  try {
    assert.deepEqual(await site.commitPluginGuidance({ runId: "live", offerId: "offer-7", deliveredIds: ["theme", "brand"] }), { pluginIds: ["theme", "brand"] });
    const expected = { method: "POST", body: { op: "commit", runId: "live", offerId: "offer-7", deliveredIds: ["theme", "brand"] },
      authorization: "Bearer private", cache: "no-store", redirect: "error" };
    assert.deepEqual(requests, [expected, expected]);
  } finally { site.finish({ runId: "live" }); }
});

test("a second lost commit reply propagates without a third attempt", async () => {
  const first = new Error("first reply lost");
  const last = new Error("second reply lost");
  const { site, requests } = await pluginSite({ reply: async ({ attempt }) => { throw attempt === 1 ? first : last; } });
  try {
    await assert.rejects(site.commitPluginGuidance({ runId: "live", offerId: "offer-7", deliveredIds: [] }), (error: unknown) => error === last);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map(request => request.body), [
      { op: "commit", runId: "live", offerId: "offer-7", deliveredIds: [] },
      { op: "commit", runId: "live", offerId: "offer-7", deliveredIds: [] },
    ]);
  } finally { site.finish({ runId: "live" }); }
});

test("an HTTP refusal of a plugin-guidance commit is not retried", async () => {
  const { site, requests } = await pluginSite({ reply: async () => new Response("{}", { status: 403 }) });
  try {
    await assert.rejects(site.commitPluginGuidance({ runId: "live", offerId: "offer-7", deliveredIds: ["theme"] }),
      { name: "Error", message: "site plugin guidance could not be recorded" });
    assert.equal(requests.length, 1);
  } finally { site.finish({ runId: "live" }); }
});

test("a cancelled plugin-guidance commit preserves cancellation and never retries", async () => {
  const controller = new AbortController();
  const reason = new Error("run cancelled");
  const { site, requests } = await pluginSite({ reply: async ({ signal }) => {
    controller.abort(reason);
    assert.equal(signal?.aborted, true, "the request carries the run's cancellation");
    throw reason;
  } });
  try {
    await assert.rejects(site.commitPluginGuidance({ runId: "live", offerId: "offer-7", deliveredIds: [] }, { signal: controller.signal }),
      (error: unknown) => error === reason);
    assert.equal(requests.length, 1);
  } finally { site.finish({ runId: "live" }); }
});

test("a terminal run cannot retry a lost plugin-guidance commit reply", async () => {
  const fault = new Error("reply lost after terminal cleanup");
  const { site, requests } = await pluginSite({ reply: async () => { site.finish({ runId: "live" }); throw fault; } });
  await assert.rejects(site.commitPluginGuidance({ runId: "live", offerId: "offer-7", deliveredIds: [] }), (error: unknown) => error === fault);
  assert.equal(requests.length, 1);
  assert.throws(() => site.withRun({ runId: "live", fn: () => site.registry.list({}) }), { message: "a live run is required for site discovery" });
});

test("a successful commit reply arriving after terminal cleanup is refused", async () => {
  const { site, requests } = await pluginSite({ reply: async () => { site.finish({ runId: "live" }); return Response.json({ pluginIds: ["late"] }); } });
  await assert.rejects(site.commitPluginGuidance({ runId: "live", offerId: "offer-7", deliveredIds: ["late"] }),
    { name: "Error", message: "a live run is required for site discovery" });
  assert.equal(requests.length, 1);
});

test("plugin offers preserve pinned text and optional guidance without recording delivery", async () => {
  const offer = { offerId: "offer-7", fullSections: [{ pluginId: "theme", text: "Theme guidance" }], fullPrefix: "Theme guidance", catalogPrefix: "theme: available" };
  const response = { prefix: "Pinned guidance", refusalPrefix: "Connection unavailable", pluginIds: ["pinned"], offer };
  const { site, requests } = await pluginSite({ reply: async () => Response.json(response) });
  try {
    assert.deepEqual(await site.offerPluginGuidance({ runId: "live" }), response);
    assert.deepEqual(requests, [{ method: "POST", body: { op: "offer", runId: "live" }, authorization: "Bearer private", cache: "no-store", redirect: "error" }]);
  } finally { site.finish({ runId: "live" }); }
});
