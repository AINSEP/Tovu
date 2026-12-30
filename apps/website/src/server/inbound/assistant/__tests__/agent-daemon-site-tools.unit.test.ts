import assert from "node:assert/strict";
import test from "node:test";
import { createToolRegistry } from "@jini-ai/core";
import { buildToolCatalogQuery } from "#src/assistant/tool-catalog-query";
import { FEDERATED_TOOL_ID_PREFIX as JINI_FEDERATED_TOOL_ID_PREFIX } from "@jini-ai/mcp/federation";
import { FEDERATED_TOOL_ID_PREFIX } from "#src/contracts/core/federated-tool-catalog";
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
        generation: String(generation), siteProvider: "example", providers: [{ id: "example", kinds: ["bar"], javascript: "/chart.js" }],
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
  invalidate();
  await assert.rejects(host.refreshComponents({ runId: "run" }));
  assert.throws(component, /unavailable/);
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
  for (const value of [JSON.stringify({ snapshot: { generation: "1", siteProvider: "x", providers: [{ id: "x", kinds: "bar" }] } }), " ".repeat(1024 * 1024 + 1)]) {
    body = value;
    await assert.rejects(host.refreshComponents({ runId: "run" }));
  }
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
  const rejection = assert.rejects(obsolete, /disconnected/);
  await new Promise<void>(resolve => setImmediate(resolve));
  await host.start({ runId: "run", principalId: "alice" });
  rejectFirst(new Error("disconnected"));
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

test("a refused site tool catalog reports the site's code and message beside the status, with secrets masked", async () => {
  const secret = "sk-ant-api03-" + "a".repeat(95);
  const bodies = [
    Response.json({ error: { code: "RUN_UNKNOWN", message: `no run for ${secret}` } }, { status: 404 }),
    new Response("<html>bad gateway</html>", { status: 502 }),
  ];
  const host = createDaemonSiteTools({ baseUrl: "http://localhost:3000", token: "private", localRegistry: createToolRegistry({}), contextFor: () => ({}) },
    { fetch: async () => bodies.shift()!, console: { warn: () => {} } });

  await assert.rejects(host.start({ runId: "one", principalId: "alice" }),
    (error: Error) => error.message.startsWith("site catalog refused (404): RUN_UNKNOWN: no run for ") && !error.message.includes(secret));
  await assert.rejects(host.start({ runId: "two", principalId: "alice" }), { message: "site catalog refused (502)" });
});

test("catalog failure logs retain the refusal reason without exposing the site's credential", async t => {
  const token = "opaque-site-capability-fixture";
  const logger = { warn: (_message: string, _cause?: string) => {} };
  const warn = t.mock.method(logger, "warn");
  const host = createDaemonSiteTools({
    baseUrl: "http://localhost:3000", token, localRegistry: createToolRegistry({}), contextFor: () => ({}),
  }, {
    fetch: async () => Response.json({ error: { code: "CATALOG_BUSY", message: `Cannot load catalog for ${token}` } }, { status: 503 }),
    console: logger,
  });

  await assert.rejects(host.start({ runId: "run", principalId: "owner" }), (error: Error) =>
    /503.*CATALOG_BUSY/.test(error.message) && !error.message.includes(token));
  assert.equal(warn.mock.callCount(), 1);
  const logged = warn.mock.calls[0]!.arguments.join(" ");
  assert.match(logged, /503.*CATALOG_BUSY.*Cannot load catalog/);
  assert.ok(!logged.includes(token), "the site capability stays out of the warning");
});

test("an older component refresh answering after a newer one does not overwrite the newer snapshot", { timeout: 4_000 }, async () => {
  const held: Array<(response: Response) => void> = [];
  const host = createDaemonSiteTools({ baseUrl: "http://localhost:3000", token: "private", localRegistry: createToolRegistry({}), contextFor: () => ({}) }, {
    fetch: async (input) => new URL(String(input)).pathname === "/internal/component-catalog"
      ? new Promise<Response>(resolve => { held.push(resolve); })
      : Response.json({ tools: [] }),
  });
  const snapshot = (provider: string) => Response.json({ snapshot: {
    generation: provider, siteProvider: provider, providers: [{ id: provider, kinds: ["bar"], javascript: "/chart.js" }],
  } });
  await host.start({ runId: "run", principalId: "alice" });
  const older = host.refreshComponents({ runId: "run" });
  const newer = host.refreshComponents({ runId: "run" });
  while (held.length < 2) await new Promise(resolve => setImmediate(resolve));

  held[1]!(snapshot("newer"));
  await newer;
  held[0]!(snapshot("older"));
  await older;

  assert.equal(host.withRun({ runId: "run", fn: () => host.components.describe({ id: "recharts.bar-chart" }) })?.provider, "newer");
  host.finish({ runId: "run" });
});

test("a tool list over the byte limit says so in plain words", async () => {
  const host = createDaemonSiteTools({ baseUrl: "http://localhost:3000", token: "private", localRegistry: createToolRegistry({}), contextFor: () => ({}) },
    { fetch: async () => new Response(" ".repeat(16 * 1024 * 1024 + 1)), console: { warn: () => {} } });
  await assert.rejects(host.start({ runId: "big", principalId: "alice" }), {
    name: "SiteCatalogTooLargeError",
    message: "The assistant's list of tools is over the 16 MB limit. Turn off a plugin or external tool server that adds many tools.",
  });
});

test("a live run's poll reads only tool-server tools, and the whole catalog only when they differ", async () => {
  const native = { id: "site_read", description: "read a record", readOnly: true };
  let connected: object[] = [];
  const paths: string[] = [];
  const host = createDaemonSiteTools({ baseUrl: "https://localhost:54321", token: "private", localRegistry: createToolRegistry({}),
    contextFor: () => ({ conversationId: "chat" }) }, { fetch: async input => {
      const url = new URL(String(input)); paths.push(url.pathname);
      return Response.json({ tools: url.pathname === "/internal/tool-catalog" ? [native, ...connected] : connected });
    } });
  const ids = () => host.withRun({ runId: "run", fn: () => host.registry.list({}).map(tool => tool.id) });
  await host.start({ runId: "run", principalId: "alice" });
  paths.length = 0;

  await host.refreshTools({ runId: "run" });
  assert.deepEqual(paths, ["/internal/tool-catalog-federated"]);

  connected = [{ id: "mcp__desk__echo", description: "echo" }];
  paths.length = 0;
  await host.refreshTools({ runId: "run" });
  assert.deepEqual(paths, ["/internal/tool-catalog-federated", "/internal/tool-catalog"]);
  assert.deepEqual(ids(), ["site_read", "mcp__desk__echo"]);

  connected = [];
  await host.refreshTools({ runId: "run" });
  assert.deepEqual(ids(), ["site_read"], "a disconnected server's tools leave the run");
  host.finish({ runId: "run" });
});

test("the daemon's copy of the tool-server prefix is Jini's", () => {
  assert.equal(FEDERATED_TOOL_ID_PREFIX, JINI_FEDERATED_TOOL_ID_PREFIX);
});

test("a refused catalog retains its HTTP status when the response body breaks", async () => {
  const host = createDaemonSiteTools({
    baseUrl: "http://localhost:3333", token: "fixture-token", localRegistry: { list: () => [] },
    contextFor: () => ({}),
  }, { fetch: async () => new Response(new ReadableStream({
    start(controller) { controller.error(new Error("response reset")); },
  }), { status: 503 }), console: { warn() {} } });

  await assert.rejects(host.start({ runId: "r", principalId: "owner" }), { message: "site catalog refused (503)" });
});
