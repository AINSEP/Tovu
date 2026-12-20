import assert from "node:assert/strict";
import test from "node:test";
import { createToolRegistry } from "@jini-ai/core";
import { filterReadOnlyToolCatalog } from "@jini-ai/daemon/read-only-tools";
import { encodeSiteToolCatalogPage, SITE_TOOL_CATALOG_PAGE_BYTES, SITE_TOOL_CATALOG_PAGING_HEADER } from "#src/assistant/site-tool-catalog-pages";
import { buildToolCatalogQuery } from "#src/assistant/tool-catalog-query";
import { constrainPrincipalToReadOnlyTools } from "#src/assistant/read-only-tool-constraint";
import { createDaemonSiteTools } from "../agent-daemon-site-tools.js";

/** Site wire fixture: the request URL is the observable scope, not a caller-global principal. */
function siteToolsFixture() {
  let generation = 0;
  let invalid = false;
  const requests: URL[] = [];
  const releases: string[][] = [];
  const local = createToolRegistry({});
  local.register({ descriptor: { id: "page.inspect", readOnly: true }, policy: { authorize: () => "allow" }, handler: async () => ({}) });
  const host = createDaemonSiteTools({ baseUrl: "https://localhost:54321", token: "private", localRegistry: local,
    contextFor: () => ({ conversationId: "chat" }) }, { buildCatalog: (source) => {
      const query = buildToolCatalogQuery(source);
      return { ...query, dispose: () => { releases.push(source.list({}).map(tool => tool.id)); query.dispose(); } };
    }, fetch: async (input, init) => {
      const url = new URL(String(input)); requests.push(url);
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer private");
      if (invalid) return new Response('{"snapshot":{}}');
      if (url.pathname === "/internal/component-catalog") return Response.json({ snapshot: {
        generation: String(generation), siteProvider: "example", providers: [{ id: "example", kinds: generation === 0 ? ["bar"] : ["line"], javascript: "/chart.js" }],
      } });
      const principal = url.searchParams.get("principalId");
      return Response.json({ tools: [{ id: `${principal}_read_${generation}`, description: "read distinctive record", readOnly: true }] });
    } });
  return { host, local, requests, releases, advance: () => { generation++; }, invalidate: () => { invalid = true; } };
}

test("concurrent principals have isolated catalogs and terminal cleanup", async () => {
  const { host, advance, releases } = siteToolsFixture();
  await host.start({ runId: "a1", principalId: "alice" });
  await host.start({ runId: "b1", principalId: "bob" });
  const ids = (runId: string) => host.withRun({ runId, fn: () => host.registry.list({}).map(tool => tool.id) });
  assert.deepEqual(ids("a1"), ["page.inspect", "alice_read_0"]);
  assert.deepEqual(ids("b1"), ["page.inspect", "bob_read_0"]);
  advance();
  await host.start({ runId: "a2", principalId: "alice" });
  assert.deepEqual(ids("a1"), ["page.inspect", "alice_read_1"], "each start refreshes that principal");
  assert.equal(releases.length, 1, "refresh disposes the previous FTS connection");
  host.finish({ runId: "a1" });
  assert.equal(releases.length, 1, "another live run retains the principal catalog");
  assert.deepEqual(ids("a2"), ["page.inspect", "alice_read_1"]);
  assert.throws(() => ids("a1"), /live run/);
  host.finish({ runId: "a2" });
  assert.equal(releases.length, 2, "the last live run releases its principal FTS connection");
  assert.throws(() => ids("a2"), /live run/);
  assert.deepEqual(ids("b1"), ["page.inspect", "bob_read_0"]);
  host.finish({ runId: "b1" });
  assert.equal(releases.length, 3);
  assert.throws(() => host.registry.list({}), /live run/);
});

test("the content_read group is read from the same run-scoped registry the route decides with", async () => {
  const { host, local } = siteToolsFixture();
  local.register({ descriptor: { id: "content_read.menu", readOnly: true }, policy: { authorize: () => "allow" }, handler: async () => ({}) });
  await host.start({ runId: "a1", principalId: "alice" });
  const members = host.withRun({ runId: "a1", fn: () => host.families.describeFamily({ familyId: "content_read" })?.members });
  assert.deepEqual(members, ["content_read.menu"]);
  host.finish({ runId: "a1" });
  assert.throws(() => host.families.describeFamily({ familyId: "content_read" }), /live run/);
});

test("component requests refresh the server snapshot and fail closed without a core fallback", async () => {
  const { host, requests, advance, invalidate } = siteToolsFixture();
  await host.start({ runId: "run", principalId: "alice" });
  await host.refreshComponents({ runId: "run" });
  const component = () => host.withRun({ runId: "run", fn: () => host.components.describe({ id: "recharts.bar-chart" }) });
  assert.equal(component()?.provider, "example");
  const request = requests.find(url => url.pathname === "/internal/component-catalog")!;
  assert.equal(request.search, "?runId=run", "principalId is never sent on the component wire");
  advance();
  await host.refreshComponents({ runId: "run" });
  const line = () => host.withRun({ runId: "run", fn: () => host.components.describe({ id: "recharts.line-chart" }) });
  assert.equal(line()?.provider, "example");
  invalidate();
  await assert.rejects(host.refreshComponents({ runId: "run" }), {
    catalog: "component", stage: "schema", code: "CATALOG_INVALID_SCHEMA",
  });
  assert.throws(component, /unavailable/);
  assert.throws(line, /unavailable/);
  host.finish({ runId: "run" });
});

test("an older component refresh cannot replace the newer provider", async () => {
  const pending: Array<(response: Response) => void> = [];
  const host = createDaemonSiteTools({ baseUrl: "http://localhost:3000", token: "private",
    localRegistry: createToolRegistry({}), contextFor: () => ({}) }, {
    fetch: async input => new URL(String(input)).pathname === "/internal/tool-catalog"
      ? Response.json({ tools: [] })
      : new Promise<Response>(resolve => { pending.push(resolve); }),
  });
  await host.start({ runId: "run", principalId: "alice" });
  const older = host.refreshComponents({ runId: "run" });
  const refused = assert.rejects(older, { message: "component catalog refresh was superseded" });
  const newer = host.refreshComponents({ runId: "run" });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(pending.length, 2);
  const [deliverOlder, deliverNewer] = pending;
  assert.ok(deliverOlder);
  assert.ok(deliverNewer);
  const snapshot = (provider: string) => Response.json({ snapshot: {
    generation: provider, siteProvider: provider, providers: [{ id: provider, kinds: ["bar"], javascript: "/chart.js" }],
  } });
  const provider = () => host.withRun({ runId: "run", fn: () => host.components.describe({ id: "recharts.bar-chart" })?.provider });
  deliverNewer(snapshot("newer"));
  await newer;
  assert.equal(provider(), "newer");
  deliverOlder(snapshot("older"));
  await refused;
  assert.equal(provider(), "newer");
  host.finish({ runId: "run" });
});

test("a component snapshot arriving after the run ended is refused rather than admitted", { timeout: 4_000 }, async () => {
  let deliver!: (response: Response) => void;
  let started!: () => void;
  const waiting = new Promise<void>(resolve => { started = resolve; });
  const requests: URL[] = [];
  const host = createDaemonSiteTools({ baseUrl: "http://localhost:3000", token: "private", localRegistry: createToolRegistry({}), contextFor: () => ({}) }, {
    fetch: async (input) => {
      const url = new URL(String(input));
      requests.push(url);
      if (requests.length === 1) return Response.json({ tools: [] });
      return new Promise<Response>(resolve => { deliver = resolve; started(); });
    },
  });
  await host.start({ runId: "ending", principalId: "alice" });
  const refresh = host.refreshComponents({ runId: "ending" });
  const refused = assert.rejects(refresh, { message: "a live run is required for site discovery" });
  await waiting;
  host.finish({ runId: "ending" });
  deliver(Response.json({ snapshot: { generation: "late", siteProvider: "example", providers: [] } }));
  await refused;
  assert.equal(requests.at(-1)?.pathname, "/internal/component-catalog");
  assert.equal(requests.at(-1)?.search, "?runId=ending");
  assert.throws(() => host.withRun({ runId: "ending", fn: () => host.components.describe({ id: "recharts.bar-chart" }) }),
    { message: "a live run is required for site discovery" });
});

test("a catalog read completing after terminal cleanup cannot resurrect its principal", async () => {
  let release!: (response: Response) => void;
  const host = createDaemonSiteTools({ baseUrl: "http://localhost:3000", token: "private", localRegistry: createToolRegistry({}), contextFor: () => ({}) },
    { fetch: async () => new Promise<Response>(resolve => { release = resolve; }) });
  const starting = host.start({ runId: "ending", principalId: "alice" });
  await new Promise<void>(resolve => setImmediate(resolve));
  host.finish({ runId: "ending" });
  release(Response.json({ tools: [{ id: "secret", readOnly: true }] }));
  await assert.rejects(starting, /live run/);
  assert.throws(() => host.withRun({ runId: "ending", fn: () => host.registry.list({}) }), /live run/);
});

test("component snapshot reads reject oversized and malformed provider metadata", async () => {
  let body = JSON.stringify({ tools: [] });
  const host = createDaemonSiteTools({ baseUrl: "http://localhost:3000", token: "private", localRegistry: createToolRegistry({}), contextFor: () => ({}) },
    { fetch: async () => new Response(body) });
  await host.start({ runId: "run", principalId: "alice" });
  body = JSON.stringify({ snapshot: { generation: "1", siteProvider: "x", providers: [{ id: "x", kinds: "bar" }] } });
  await assert.rejects(host.refreshComponents({ runId: "run" }), { code: "CATALOG_INVALID_SCHEMA" });
  body = " ".repeat(1024 * 1024 + 1);
  await assert.rejects(host.refreshComponents({ runId: "run" }), { code: "CATALOG_RESPONSE_LIMIT" });
  host.finish({ runId: "run" });
});

test("the inherited site tool token is removed before any CLI or plugin runtime can inherit it", async () => {
  const { daemonInitializer, daemonSource, statementsFor, evaluateDaemonExpression } = await import("./helpers/daemon-source.js");
  const { ensureToolExecToken } = await import("#src/assistant/daemon-access");
  const env = { TOVU_TOOL_EXEC_TOKEN: "inherited-site-secret" };
  const token = evaluateDaemonExpression<string>(daemonInitializer("siteToolToken"), { ensureToolExecToken, env, toolExecTokenHolder: {} });
  assert.equal(typeof token, "string");
  assert.equal(env.TOVU_TOOL_EXEC_TOKEN, undefined);
  const initializer = daemonInitializer("siteToolToken");
  assert.ok(initializer.pos < daemonInitializer("assistantRuntime").pos, "clear the inherited environment before constructing the agent runtime");
  const root = statementsFor("agent-daemon-scope.ts", "createSiteScope");
  const runtimeIndex = root.findIndex(statement => statement.getText(statement.getSourceFile()).includes("= createScopeRuntime("));
  const routeIndex = statementsFor("agent-daemon-scope.ts", "createSiteScope.try").findIndex(statement => statement.getText(statement.getSourceFile()).startsWith("const routeDeps ="));
  const tryIndex = root.findIndex(statement => statement.getText(statement.getSourceFile()).startsWith("try"));
  assert.ok(runtimeIndex >= 0 && tryIndex > runtimeIndex && routeIndex >= 0, "clear the inherited environment before plugin composition");
});

test("an obsolete start failure cannot remove a newer start of the same run", async () => {
  let rejectFirst!: (error: Error) => void;
  let reads = 0;
  const host = createDaemonSiteTools({ baseUrl: "http://localhost:3000", token: "private", localRegistry: createToolRegistry({}), contextFor: () => ({}) },
    { fetch: async () => ++reads === 1 ? new Promise<Response>((_resolve, reject) => { rejectFirst = reject; })
      : Response.json({ tools: [{ id: "current", readOnly: true }] }) });
  const obsolete = host.start({ runId: "run", principalId: "alice" });
  const disconnected = new Error("disconnected");
  const rejection = assert.rejects(obsolete, { code: "CATALOG_READ_FAILED", cause: disconnected });
  await new Promise<void>(resolve => setImmediate(resolve));
  await host.start({ runId: "run", principalId: "alice" });
  rejectFirst(disconnected);
  await rejection;
  assert.deepEqual(host.withRun({ runId: "run", fn: () => host.registry.list({}).map(tool => tool.id) }), ["current"]);
  host.finish({ runId: "run" });
});

test("a live run cannot be rebound to another principal", async () => {
  const { host } = siteToolsFixture();
  await host.start({ runId: "run", principalId: "alice" });
  await assert.rejects(host.start({ runId: "run", principalId: "bob" }), /cannot change principal/);
  assert.deepEqual(host.withRun({ runId: "run", fn: () => host.registry.list({}).map(tool => tool.id) }), ["page.inspect", "alice_read_0"]);
  host.finish({ runId: "run" });
});

test("plugin preflight sends only the live run id and closes after receiving its prepared prefix", async () => {
  const requests: RequestInit[] = [];
  const host = createDaemonSiteTools({ baseUrl: "https://site.example", token: "private", localRegistry: createToolRegistry({}), contextFor: () => ({}) }, {
    fetch: async (url, init) => {
      if (new URL(String(url)).pathname === "/internal/tool-catalog") return Response.json({ tools: [] });
      requests.push(init!);
      return Response.json({ prefix: "site prepared guidance", refusalPrefix: "refused connection", pluginIds: ["parent-plugin"] });
    },
  });
  await host.start({ runId: "live", principalId: "member" });
  // The site's preflight reply also names the parent plugins a subagent must load (assistant-tool-exec.ts).
  assert.deepEqual(await host.preflight({ runId: "live" }), { prefix: "site prepared guidance", refusalPrefix: "refused connection", pluginIds: ["parent-plugin"] });
  assert.deepEqual(JSON.parse(String(requests[0]?.body)), { runId: "live" });
  assert.equal(requests[0]?.redirect, "error");
  host.finish({ runId: "live" });
  await assert.rejects(host.preflight({ runId: "live" }), /live run/);
});

test("the agent launches only after site catalog and plugin preparation finish", async () => {
  const { captureDaemonRun } = await import("./helpers/daemon-source.js");
  const order: string[] = [];
  const input = await captureDaemonRun({ prompt: "hello" }, { bindings: {
    siteTools: { start: async () => { order.push("catalog"); }, preflight: async () => { order.push("preflight"); return { prefix: "site guidance", refusalPrefix: "withheld connection", pluginIds: [] }; },
      withRun: ({ fn }: { fn: () => unknown }) => fn(), finish() {} },
  } });
  assert.deepEqual(order, ["catalog", "preflight"]);
  assert.match(input.prompt, /site guidance/);
  assert.match(input.prompt, /withheld connection/);
});

test("a 300-tool catalog with long descriptions installs whole, and the read-only grant still filters it", async () => {
  const tools = Array.from({ length: 300 }, (_, index) => ({
    id: `site_tool_${index}`, description: `Tool ${index} ${"detail ".repeat(8_500)}`, readOnly: index !== 0,
  }));
  const body = JSON.stringify({ tools });
  assert.ok(Buffer.byteLength(body) > 16 * 1024 * 1024,
    "the fixture exceeds the former single-response budget");
  const offsets: number[] = [];
  const host = createDaemonSiteTools({ baseUrl: "http://localhost:3000", token: "private", localRegistry: createToolRegistry({}), contextFor: () => ({}) },
    { fetch: async (input, init) => {
      assert.equal(new Headers(init?.headers).get(SITE_TOOL_CATALOG_PAGING_HEADER), "1");
      const query = new URL(String(input)).searchParams;
      const offset = Number(query.get("offset") ?? "0");
      offsets.push(offset);
      const page = encodeSiteToolCatalogPage({ tools, offset });
      assert.ok(page);
      assert.ok(Buffer.byteLength(page.body) <= SITE_TOOL_CATALOG_PAGE_BYTES);
      assert.equal(query.get("snapshot"), offset === 0 ? null : page.snapshot);
      return new Response(page.body);
    } });
  await host.start({ runId: "large", principalId: "alice" });
  try {
    assert.ok(offsets.length > 1);
    const installed = host.withRun({ runId: "large", fn: () => host.registry.list({}) });
    assert.equal(installed.length, 300, "every tool of a large catalog installs across bounded pages");
    assert.equal(installed.find(tool => tool.id === "site_tool_299")?.description, tools[299]!.description,
      "a long description crosses discovery intact; no description-length clip");
    const full = host.withRun({ runId: "large", fn: () =>
      filterReadOnlyToolCatalog({ principal: { id: "alice" }, registry: host.registry, catalog: host.catalog }).describe({ id: "site_tool_0" }) });
    assert.ok(full, "a full grant sees the write tool");
    const granted = host.withRun({ runId: "large", fn: () => {
      const visible = filterReadOnlyToolCatalog({ principal: constrainPrincipalToReadOnlyTools({ id: "alice" }), registry: host.registry, catalog: host.catalog });
      return { write: visible.describe({ id: "site_tool_0" }), read: visible.describe({ id: "site_tool_299" }) };
    } });
    assert.equal(granted.write, null, "the grant filter still hides a write tool after a large install");
    assert.ok(granted.read, "read-only tools remain discoverable");
  } finally { host.finish({ runId: "large" }); }
});

test("a catalog whose snapshot changes between pages leaves no partial run catalog", async () => {
  const host = createDaemonSiteTools({ baseUrl: "http://localhost:3000", token: "private",
    localRegistry: createToolRegistry({}), contextFor: () => ({}) }, {
    fetch: async (input) => new URL(String(input)).searchParams.has("offset")
      ? Response.json({ tools: [], page: { snapshot: "b".repeat(64), nextOffset: null } })
      : Response.json({ tools: [{ id: "first" }], page: { snapshot: "a".repeat(64), nextOffset: 1 } }),
  });
  await assert.rejects(host.start({ runId: "changing", principalId: "alice" }), {
    catalog: "tool", stage: "pagination", code: "CATALOG_INCOMPLETE",
  });
  assert.throws(() => host.withRun({ runId: "changing", fn: () => host.registry.list({}) }), /live run/);
});
