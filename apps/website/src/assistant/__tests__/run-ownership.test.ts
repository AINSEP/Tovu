import { daemonSource, daemonStatements, statementsFor } from "../../server/inbound/assistant/__tests__/helpers/daemon-source.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";
import ts from "typescript";

import { createInMemoryEventLog, createRunLifecycle, type RunLifecycle } from "@jini-ai/daemon";
import { runRoutes, type RunStartHandler } from "@jini-ai/daemon/http";
import { createLocalSameOriginPolicy, type RouteHostContext } from "@jini-ai/core/contracts/server";
import { daemonRouteHost, mountJiniRoutes } from "../../platform/express/jini-routes.js";

import { createOwnedRunListHandler, createRunOwnerRegistry, requireRunOwnership, RUN_PRINCIPAL_HEADER, type RunOwnerRegistry } from "../daemon-access.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

/**
 * @file Cross-principal authorization coverage for the agent daemon's `/api/runs` surface
 * (`assistant/run-ownership.ts`).
 *
 * The app under test mounts the ownership middleware and the owner-scoped list handler ahead of
 * the REAL `@jini-ai/daemon` `runRoutes`, against a REAL `RunLifecycle` — the same
 * composition `agent-daemon-server.ts` performs. That matters for more than realism: the central
 * claim of the 404-over-403 decision is that a non-owner's refusal is indistinguishable from a
 * genuinely unknown run, and only a test that provokes both responses from the same server can
 * show it. A fake http-kit would let this file assert its own assumptions about someone else's
 * error text and pass forever after that text changed.
 *
 * `agent-daemon-server.ts` itself is a top-level side-effecting script (it opens a real port and a
 * real `content.db` connection on import), so — exactly as `daemon-auth.test.ts` documents for the
 * bearer gate — the composition is reproduced here rather than imported. {@link recordOwnerOnStart}
 * is the two-line twin of its `onStarted` owner-recording step.
 */

const ALICE = "principal-alice";
const BOB = "principal-bob";

function contextRefFor(principalId: string, prompt: string): string {
  return JSON.stringify({ prompt, principalId });
}

interface Harness {
  baseUrl: string;
  lifecycle: RunLifecycle;
  registry: RunOwnerRegistry;
  close: () => Promise<void>;
}

async function bootDaemonRoutes(): Promise<Harness> {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const registry = createRunOwnerRegistry({}, {});

  /** Mirrors `agent-daemon-server.ts`'s `onStarted`: decode the proxy's `contextRef`, record the owner. */
  const recordOwnerOnStart: RunStartHandler = ({ request, run }) => {
    // A malformed contextRef records no owner, exactly like the real `onStarted`'s early return.
    let principalId: string;
    try {
      ({ principalId } = JSON.parse(request.contextRef) as { principalId: string });
    } catch {
      return;
    }
    registry.record({ runId: run.id, principalId: principalId }, {});
  };

  const app = express();
  app.use(express.json());
  app.use("/api/runs/:runId", requireRunOwnership({ registry: registry, lifecycle: lifecycle }, {}));
  app.get("/api/runs", createOwnedRunListHandler({ lifecycle, registry }, {}));
  const resolvedPortRef = { current: 0 };
  const adapter: RouteHostContext = { originPolicy: createLocalSameOriginPolicy({ port: () => resolvedPortRef.current, env: {},
    // Same origin-config env names `agent-daemon-server.ts` passes; an empty `env` keeps the guard
    // hermetic (no ambient JINI_* var can widen or narrow what counts as same-origin here).
    config: { allowedOriginsEnvVar: "JINI_ALLOWED_ORIGINS", webPortEnvVar: "JINI_WEB_PORT", bindHostEnvVar: "JINI_BIND_HOST" } }) };
  // 100 KiB: the default limit of the `express.json()` parser above.
  mountJiniRoutes({ app, routes: runRoutes({ deps: { lifecycle, onStarted: recordOwnerOnStart }, host: daemonRouteHost({ context: adapter, parserLimitBytes: 100 * 1024, errors: createRouteIncidentReporter().errors }) }) });

  const server: Server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  // http-kit's `requireSameOrigin` routes (run start, run cancel) compare the request's `Host`
  // against this ref, so it has to hold the ephemeral port the OS just handed out — the real
  // daemon sets it to its own fixed port for the same reason.
  resolvedPortRef.current = port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    lifecycle,
    registry,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Starts a run through the real `POST /api/runs`, in the exact wire shape Tovu's proxy sends. */
async function startRun(harness: Harness, principalId: string, prompt = "hello"): Promise<string> {
  const res = await fetch(`${harness.baseUrl}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: principalId },
    body: JSON.stringify({ contextRef: contextRefFor(principalId, prompt) }),
  });
  assert.equal(res.status, 201, "run creation is not owner-scoped — a run has no owner until it exists");
  return ((await res.json()) as { run: { id: string } }).run.id;
}

function asPrincipal(principalId: string): Record<string, string> {
  return { [RUN_PRINCIPAL_HEADER]: principalId };
}

// Characterization of the origin gate the daemon binds with `createLocalSameOriginPolicy`: a browser page on
// another origin cannot start a run, even through a loopback address, and a page the daemon itself served can.
test("the daemon's same-origin policy refuses a foreign-origin run start and admits its own page", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  const start = (origin: string) => fetch(`${harness.baseUrl}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, [RUN_PRINCIPAL_HEADER]: ALICE },
    body: JSON.stringify({ contextRef: contextRefFor(ALICE, "hello") }),
  });

  const foreign = await start("https://evil.example");
  const own = await start(harness.baseUrl);

  assert.equal(foreign.status, 403);
  assert.deepEqual(await foreign.json(), { error: { code: "FORBIDDEN", message: "cross-origin request rejected" } });
  assert.equal(own.status, 201);
});

test("a non-owner cannot read another principal's run status", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  const runId = await startRun(harness, ALICE);

  const owner = await fetch(`${harness.baseUrl}/api/runs/${runId}`, { headers: asPrincipal(ALICE) });
  const stranger = await fetch(`${harness.baseUrl}/api/runs/${runId}`, { headers: asPrincipal(BOB) });

  assert.equal(owner.status, 200, "the principal that started the run must still be able to read it");
  assert.equal(stranger.status, 404);
});

test("the non-owner refusal is byte-identical to a genuinely unknown run, so a runId cannot be confirmed", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  const runId = await startRun(harness, ALICE);

  const refused = await fetch(`${harness.baseUrl}/api/runs/${runId}`, { headers: asPrincipal(BOB) });
  const nonexistent = await fetch(`${harness.baseUrl}/api/runs/${runId}-not-a-real-run`, { headers: asPrincipal(BOB) });

  assert.equal(refused.status, nonexistent.status);
  assert.deepEqual(
    await refused.json(),
    JSON.parse((await nonexistent.text()).replaceAll(`${runId}-not-a-real-run`, runId)),
    "http-kit writes the unknown-run body; a non-owner's must match it exactly, id substitution aside"
  );
});

test("a non-owner cannot subscribe to another principal's run event stream — the whole transcript", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  const runId = await startRun(harness, ALICE, "a private prompt");

  const refused = await fetch(`${harness.baseUrl}/api/runs/${runId}/events`, { headers: asPrincipal(BOB) });
  const nonexistent = await fetch(`${harness.baseUrl}/api/runs/nope/events`, { headers: asPrincipal(BOB) });

  assert.equal(refused.status, 404);
  assert.equal(refused.headers.get("content-type")?.startsWith("application/json"), true, "a refusal is not an SSE stream");
  assert.deepEqual(
    await refused.json(),
    await nonexistent.json(),
    "the SSE route's unknown-run body omits the id — the refusal must omit it too"
  );
});

test("the owner can still stream their own run's events", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  const runId = await startRun(harness, ALICE);
  // Terminal first: `createSseChannel` closes on the `end` event, so a finished run's stream
  // completes instead of holding the request open for the length of the test.
  await harness.lifecycle.finish({ runId, status: "succeeded", code: 0, signal: null, resumable: false });

  const res = await fetch(`${harness.baseUrl}/api/runs/${runId}/events`, { headers: asPrincipal(ALICE) });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type")?.startsWith("text/event-stream"), true);
  assert.match(await res.text(), /"end"/);
});

test("a non-owner cannot cancel another principal's in-flight run, and the run keeps running", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  const runId = await startRun(harness, ALICE);

  const cancellations: unknown[] = [];
  t.after(harness.lifecycle.onCancelRequested({ runId, listener: (request) => cancellations.push(request) }));
  const res = await fetch(`${harness.baseUrl}/api/runs/${runId}/cancel`, { method: "POST", headers: asPrincipal(BOB) });

  assert.equal(res.status, 404);
  assert.equal((await harness.lifecycle.get({ runId }))?.state, "running", "a refused cancel must have no side effect");
  assert.deepEqual(cancellations, [], "a refused cancel must not record cancellation intent");

  // Prove this same listener can observe cancellation, so the denial assertion is not vacuous.
  const allowed = await fetch(`${harness.baseUrl}/api/runs/${runId}/cancel`, {
    method: "POST", headers: { ...asPrincipal(ALICE), "content-type": "application/json" },
    body: JSON.stringify({ reason: "owner control" }),
  });
  assert.equal(allowed.status, 200);
  assert.deepEqual(cancellations, [{ runId, reason: "owner control" }]);
});

// A run with no recorded owner (its contextRef was malformed, so no principal could be decoded)
// used to be open to every admin. Unknown ownership must fail closed.
test("a run with no recorded owner is unreadable and uncancellable by every admin", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  const res = await fetch(`${harness.baseUrl}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: ALICE },
    body: JSON.stringify({ contextRef: "not json" }),
  });
  assert.equal(res.status, 201);
  const runId = ((await res.json()) as { run: { id: string } }).run.id;
  assert.equal(harness.registry.ownerOf({ runId: runId }, {}), undefined);

  const cancellations: unknown[] = [];
  t.after(harness.lifecycle.onCancelRequested({ runId, listener: (request) => cancellations.push(request) }));
  const read = await fetch(`${harness.baseUrl}/api/runs/${runId}`, { headers: asPrincipal(BOB) });
  const cancel = await fetch(`${harness.baseUrl}/api/runs/${runId}/cancel`, { method: "POST", headers: asPrincipal(BOB) });

  assert.equal(read.status, 404);
  assert.deepEqual(await read.json(), { error: { code: "NOT_FOUND", message: `run "${runId}" was not found` } });
  assert.equal(cancel.status, 404);
  assert.equal((await harness.lifecycle.get({ runId }))?.state, "running", "a refused cancel must have no side effect");
  assert.deepEqual(cancellations, [], "an ownerless run must receive no cancellation intent");

  harness.registry.record({ runId, principalId: ALICE }, {});
  const allowed = await fetch(`${harness.baseUrl}/api/runs/${runId}/cancel`, {
    method: "POST", headers: { ...asPrincipal(ALICE), "content-type": "application/json" },
    body: JSON.stringify({ reason: "recorded owner control" }),
  });
  assert.equal(allowed.status, 200);
  assert.deepEqual(cancellations, [{ runId, reason: "recorded owner control" }]);
});

test("forget() drops a run's owner, so the registry does not grow for the daemon's lifetime", () => {
  const registry = createRunOwnerRegistry({}, {});
  registry.record({ runId: "run-1", principalId: ALICE }, {});
  registry.forget({ runId: "run-1" }, {});
  assert.equal(registry.ownerOf({ runId: "run-1" }, {}), undefined);
});

test("the owner can cancel their own run", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  const runId = await startRun(harness, ALICE);
  const otherRunId = await startRun(harness, ALICE, "another run");
  const cancelledRunIds: string[] = [];
  for (const id of [runId, otherRunId]) {
    t.after(harness.lifecycle.onCancelRequested({ runId: id, listener: () => cancelledRunIds.push(id) }));
  }

  const res = await fetch(`${harness.baseUrl}/api/runs/${runId}/cancel`, { method: "POST", headers: asPrincipal(ALICE) });

  assert.equal(res.status, 200);
  assert.deepEqual(cancelledRunIds, [runId], "only the requested run receives intent, exactly once");
});

test("ownership outlives the run — a finished run is still readable, so it must still be guarded", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  const runId = await startRun(harness, ALICE);
  await harness.lifecycle.finish({ runId, status: "succeeded", code: 0, signal: null, resumable: false });

  const owner = await fetch(`${harness.baseUrl}/api/runs/${runId}`, { headers: asPrincipal(ALICE) });
  const stranger = await fetch(`${harness.baseUrl}/api/runs/${runId}`, { headers: asPrincipal(BOB) });

  assert.equal(owner.status, 200);
  assert.equal(stranger.status, 404, "the delegated-tool map is cleared on terminal; the ownership record must not be");
});

test("run-scoped routes fail closed when no principal is asserted", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  const runId = await startRun(harness, ALICE);
  const cancellations: unknown[] = [];
  t.after(harness.lifecycle.onCancelRequested({ runId, listener: (request) => cancellations.push(request) }));

  const status = await fetch(`${harness.baseUrl}/api/runs/${runId}`);
  const events = await fetch(`${harness.baseUrl}/api/runs/${runId}/events`);
  const cancel = await fetch(`${harness.baseUrl}/api/runs/${runId}/cancel`, { method: "POST" });
  const list = await fetch(`${harness.baseUrl}/api/runs`);

  for (const res of [status, events, cancel, list]) {
    assert.equal(res.status, 401);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "UNAUTHENTICATED");
  }
  assert.equal((await harness.lifecycle.get({ runId }))?.state, "running", "the unauthenticated cancel must not have landed");
  assert.deepEqual(cancellations, [], "an unauthenticated cancel must receive no cancellation intent");

  const allowed = await fetch(`${harness.baseUrl}/api/runs/${runId}/cancel`, {
    method: "POST", headers: { ...asPrincipal(ALICE), "content-type": "application/json" },
    body: JSON.stringify({ reason: "authenticated owner control" }),
  });
  assert.equal(allowed.status, 200);
  assert.deepEqual(cancellations, [{ runId, reason: "authenticated owner control" }]);
});

test("GET /api/runs lists only the caller's own runs, not every run on the daemon", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  const aliceRun = await startRun(harness, ALICE);
  const bobRun = await startRun(harness, BOB);

  const res = await fetch(`${harness.baseUrl}/api/runs`, { headers: asPrincipal(ALICE) });

  assert.equal(res.status, 200);
  const { runs } = (await res.json()) as { runs: { id: string }[] };
  assert.deepEqual(
    runs.map((run) => run.id),
    [aliceRun],
    "enumerating other principals' run ids is what turns an unguessable id into a targetable one"
  );
  assert.equal(runs.some((run) => run.id === bobRun), false);
});

test("the ?contextRef= filter still applies, and stays owner-scoped underneath it", async (t) => {
  const harness = await bootDaemonRoutes();
  t.after(harness.close);
  await startRun(harness, ALICE, "first");
  const second = await startRun(harness, ALICE, "second");
  // Byte-identical contextRef, different principal — the filter alone would return both.
  const { run: bobRun } = await harness.lifecycle.start({ contextRef: contextRefFor(ALICE, "second") });
  harness.registry.record({ runId: bobRun.id, principalId: BOB }, {});
  const sameContext = await harness.lifecycle.list({}, { contextRef: contextRefFor(ALICE, "second") });
  assert.deepEqual(sameContext.map((run) => run.id).sort(), [second, bobRun.id].sort());

  const res = await fetch(
    `${harness.baseUrl}/api/runs?contextRef=${encodeURIComponent(contextRefFor(ALICE, "second"))}`,
    { headers: asPrincipal(ALICE) }
  );

  const { runs } = (await res.json()) as { runs: { id: string }[] };
  assert.equal(res.status, 200);
  assert.deepEqual(
    runs.map((run) => run.id),
    [second]
  );
});

test("the production daemon mounts ownership before run routes and records the decoded principal on start", () => {
  const source = readFileSync(new URL("../../server/inbound/assistant/agent-daemon-scope.ts", import.meta.url), "utf8");
  const parsed = daemonSource;
  const printer = ts.createPrinter({ removeComments: true });
  const text = (node: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()).replace(/\s+/g, " ").trim();
  // Only unconditional top-level statements count: dead branches and comments cannot satisfy this.
  const httpStatements = ['mountIntake', 'mountGuards', 'mountRunRoutes', 'mountDelegatedRoutes', 'mountSurfaceRoutes']
    .flatMap(owner => statementsFor('agent-daemon-scope-http.ts', owner));
  const statements = httpStatements.map(text);
  const gate = statements.indexOf('app.use(requireAgentDaemonToken({ env: authEnv, runScopedCallers: runCredentials }, {}));');
  const ownership = statements.indexOf('app.use("/api/runs/:runId", requireRunOwnership({ registry: runOwners, lifecycle: lifecycle }, {}));');
  const list = statements.indexOf('app.get("/api/runs", createOwnedRunListHandler({ lifecycle, registry: runOwners }, {}));');
  // The run routes are a list handed to `mountJiniRoutes`: the statement is `mountJiniRoutes({ app, routes: runRoutes({ ... }) })`.
  const mountsRunRoutes = (node: ts.Statement): boolean => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
    && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "mountJiniRoutes"
    && node.expression.arguments.some((argument) => ts.isObjectLiteralExpression(argument) && argument.properties.some((property) =>
      ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === "routes"
      && ts.isCallExpression(property.initializer) && ts.isIdentifier(property.initializer.expression) && property.initializer.expression.text === "runRoutes"));
  const routes = httpStatements.findIndex(mountsRunRoutes);
  assert.ok(gate >= 0 && ownership > gate && list > gate && routes > ownership && routes > list,
    "both owner gates must execute after authentication and before the unscoped http-kit routes");

  const registration = statementsFor("agent-daemon-run-start.ts", "registerLiveRun");
  assert.ok(registration.some(node => text(node) === "runOwners.record({ runId: run.id, principalId: principal.id }, {});"));
  const decoding = statementsFor("agent-daemon-run-start.ts", "decodeRunStart");
  assert.ok(decoding.some(node => ts.isTryStatement(node)
    && node.tryBlock.statements.some(statement => text(statement) === "const decoded = parseRunStartContextRef({ contextRef: request.contextRef });")
    && node.tryBlock.statements.some(statement => text(statement) === "principal = Object.freeze({ id: decoded.principalId });")
    && node.catchClause?.block.statements.some(ts.isReturnStatement)));
  const handler = statementsFor("agent-daemon-run-start.ts", "onStarted").map(text);
  const decode = handler.findIndex(statement => statement.startsWith("const decoded = decodeRunStart("));
  const refusal = handler.findIndex(statement => statement === "if (!decoded) return;");
  const record = handler.indexOf("registerLiveRun(runPorts);");
  assert.ok(decode >= 0 && refusal > decode && record > refusal);

});
