import { NOOP_OPERATION_TRACKER } from "@jini-ai/core/errors/reporter";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import type { ErrorRequestHandler } from "express";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { defineJsonRoute, err, ok, type RouteInputContext } from "@jini-ai/core/contracts/server";
import { RouteRefusalError, rejectRoute } from "@jini-ai/core/errors/route-refusal";
import { CONTENT_ENTRY_MAX_BODY_BYTES } from "@jini-ai/cms/admin-http/limits";

import { rejectOversizedJsonBody } from "#src/server/inbound/shared/body-size-limit";
import { authorizeOrRespond } from "../authorize-guard.js";
import { mountAdminJsonRoute, mountPublicJsonRoute } from "../admin-json-route-ports.js";
import { adminJsonRoutePorts, adminPortsFor, createAdminJsonRoutePorts } from "../admin-request-ports.js";
import { captureRes, listen } from "./fixtures/port-harness.js";

/**
 * B8 gate for every Jini route spec mounted through the host ports: a returned parse failure, a
 * returned handler failure and a thrown refusal reach the caller in Tovu's flat envelope; the
 * Express 413 keeps its exact legacy body; the 404/403/500 come from the hand-written helpers.
 */
type Mode = "ok" | "parse" | "handle" | "refuse" | "crash";
const path = "/api/admin/v1/workspaces/:workspaceId/probe";

function probeRoute(calls: string[]) {
  return defineJsonRoute<{ mode: Mode }, { done: true }, { probe: true }, { id: string }>({
    method: "post", path,
    parse: (raw: RouteInputContext) => {
      const mode = (raw.body as { mode?: Mode } | null)?.mode ?? "ok";
      return mode === "parse" ? err({ error: { code: "BAD_REQUEST", message: "mode is invalid" } }) : ok({ value: { mode } });
    },
    handle: async ({ input, authorize }) => {
      await authorize!({ permission: "probe.write", entityType: "probe" });
      calls.push(input.mode);
      if (input.mode === "handle") return err({ error: { code: "NOT_FOUND", message: "probe not found" } });
      if (input.mode === "refuse") rejectRoute({ status: 409, error: "probe is busy", code: "PROBE_BUSY" });
      if (input.mode === "crash") throw new Error("secret driver detail /var/db/site.sqlite");
      return ok({ value: { done: true } });
    },
  }, { successStatus: 201 });
}

type ServeOptions = {
  allowed?: boolean; publishTrust?: boolean; direct?: boolean; noPrincipal?: boolean; deferMissingPrincipal?: boolean; forwardRejection?: boolean;
  authorizationByPermission?: Record<string, "guarded" | "direct">;
};

async function serve(options: ServeOptions = {}) {
  const calls: string[] = [];
  const authorizeCalls: unknown[] = [];
  const app = express();
  app.use(express.json({ limit: "15mb" }));
  app.use((_req, res, next) => {
    if (!options.noPrincipal) res.locals.principal = { id: "caller", kind: "user" };
    if (options.publishTrust) res.locals.publishTrust = { sourceInstallationId: "src", capabilities: ["probe.write"], entityTypes: ["probe"], generation: 1 };
    next();
  });
  app.post(path, rejectOversizedJsonBody({ maxBytes: CONTENT_ENTRY_MAX_BODY_BYTES }));
  const authorize = async (input: unknown) => { authorizeCalls.push(input); return { allowed: options.allowed ?? true, reason: "no_grant" }; };
  const mountOptions = {
    ...(options.direct ? { authorization: "direct" as const } : {}),
    ...(options.deferMissingPrincipal ? { deferMissingPrincipal: true } : {}),
    ...(options.forwardRejection ? { forwardRejection: true } : {}),
    ...(options.authorizationByPermission ? { authorizationByPermission: options.authorizationByPermission } : {}),
  };
  mountAdminJsonRoute({ errors: createRouteIncidentReporter().errors, app, spec: probeRoute(calls), deps: { probe: true, workspaceId: "local", authorize } as never }, mountOptions);
  mountPublicJsonRoute({ errors: createRouteIncidentReporter().errors, app, spec: defineJsonRoute<void, void, object>({ method: "get", path: "/public/probe",
    parse: () => ok({ value: undefined }), handle: async () => { throw new Error("private"); } }), deps: {},
  failure: { operation: "probe:public", visitorError: "The site couldn’t load the probe." } });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async (body: unknown, workspace = "local") => {
    const response = await fetch(`${base}/api/admin/v1/workspaces/${workspace}/probe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  /** The probe route's own handler name (the last layer on its path; the 413 cap is registered first). */
  const probeHandlerName = () => {
    const layers = (app as unknown as { _router: { stack: { route?: { path: string; stack: { name: string }[] } }[] } })._router.stack;
    return layers.filter((layer) => layer.route?.path === path).at(-1)!.route!.stack.map((entry) => entry.name);
  };
  return { calls, authorizeCalls, base, send, probeHandlerName, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("returned parse, returned handler and thrown refusal all answer in the flat envelope", async (t) => {
  const s = await serve();
  t.after(s.close);
  assert.deepEqual(await s.send({ mode: "parse" }), { status: 400, body: { error: "mode is invalid", code: "BAD_REQUEST" } });
  assert.deepEqual(await s.send({ mode: "handle" }), { status: 404, body: { error: "probe not found", code: "NOT_FOUND" } });
  assert.deepEqual(await s.send({ mode: "refuse" }), { status: 409, body: { error: "probe is busy", code: "PROBE_BUSY" } });
  assert.deepEqual(await s.send({ mode: "ok" }), { status: 201, body: { done: true } });
});

test("a returned validation refusal keeps its field details in the flat admin envelope", async t => {
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "caller", kind: "user" }; next(); });
  const spec = defineJsonRoute<void, void, object, { id: string }>({
    method: "get", path: "/admin/report",
    parse: () => err({ error: { code: "BAD_REQUEST", message: "Invalid report date.", details: { field: "publishedAfter" } } }),
    handle: async () => assert.fail("a rejected input cannot start the report"),
  });
  mountAdminJsonRoute({ app, spec, errors: createRouteIncidentReporter().errors, deps: {
    workspaceId: "local", authorize: async () => ({ allowed: true, reason: "ok" }),
  } });
  const server = await listen({ app });
  t.after(server.close);
  assert.deepEqual(await server.call("/admin/report"), { status: 400, body: {
    code: "BAD_REQUEST", error: "Invalid report date.", details: { field: "publishedAfter" },
  } });
});

test("the Express cap answers the exact legacy 413 before the route runs", async (t) => {
  const s = await serve();
  t.after(s.close);
  const atCap = { mode: "ok", pad: "" };
  atCap.pad = "x".repeat(CONTENT_ENTRY_MAX_BODY_BYTES - JSON.stringify(atCap).length);
  assert.equal((await s.send(atCap)).status, 201);
  const over = { ...atCap, pad: `${atCap.pad}x` };
  assert.deepEqual(await s.send(over), { status: 413, body: { error: "Content too large to save.", code: "PAYLOAD_TOO_LARGE" } });
  assert.deepEqual(s.calls, ["ok"]);
});

test("a foreign workspace is the shared 404 and never reaches authorization", async (t) => {
  const s = await serve();
  t.after(s.close);
  assert.deepEqual(await s.send({ mode: "ok" }, "other"), { status: 404, body: { error: "workspace was not found" } });
  assert.deepEqual(s.authorizeCalls, []);
});

test("a deployment-level path without :workspaceId never runs the workspace guard", async (t) => {
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.principal = { id: "caller", kind: "user" }; next(); });
  mountAdminJsonRoute({ errors: createRouteIncidentReporter().errors, app, spec: defineJsonRoute<void, { ok: true }, object, { id: string }>({ method: "get", path: "/api/admin/v1/deployment-probe",
    parse: () => ok({ value: undefined }), handle: async () => ok({ value: { ok: true as const } }) }),
  deps: { workspaceId: "local", authorize: async () => ({ allowed: true, reason: "ok" }) } as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/v1/deployment-probe`);
  assert.deepEqual({ status: response.status, body: await response.json() }, { status: 200, body: { ok: true } });
});

test("a denial writes the same 403 body as authorizeOrRespond", async (t) => {
  const s = await serve({ allowed: false });
  t.after(s.close);
  const legacy = { status: 0, body: undefined as unknown };
  const res = { locals: {}, status(code: number) { legacy.status = code; return this; }, json(body: unknown) { legacy.body = body; return this; } };
  await authorizeOrRespond({ res: res as never, authorize: async () => ({ allowed: false, reason: "no_grant" }),
    params: { principalId: "caller", permission: "probe.write", workspaceId: "local", entityType: "probe" } });
  assert.deepEqual(await s.send({ mode: "ok" }), legacy);
  assert.deepEqual(s.authorizeCalls, [{ principalId: "caller", permission: "probe.write", workspaceId: "local", entityType: "probe" }]);
});

test("a publishing credential answers from its grant unless the route is mounted direct", async (t) => {
  const guarded = await serve({ allowed: false, publishTrust: true });
  t.after(guarded.close);
  assert.equal((await guarded.send({ mode: "ok" })).status, 201);
  assert.deepEqual(guarded.authorizeCalls, []);
  const direct = await serve({ allowed: false, publishTrust: true, direct: true });
  t.after(direct.close);
  assert.equal((await direct.send({ mode: "ok" })).status, 403);
  assert.equal(direct.authorizeCalls.length, 1);
});

// rv1123e K1-tovu #1: the mount-wide mode is a default; a per-permission override picks the decision
// source for one permission only (Menus: the raw-HTML check is guarded on a direct mount).
test("a per-permission override selects grant or RBAC for that permission, in both directions", async (t) => {
  const guardedOnDirect = await serve({ allowed: false, publishTrust: true, direct: true, authorizationByPermission: { "probe.write": "guarded" } });
  t.after(guardedOnDirect.close);
  assert.equal((await guardedOnDirect.send({ mode: "ok" })).status, 201);
  assert.deepEqual(guardedOnDirect.authorizeCalls, []);
  const directOnGuarded = await serve({ allowed: false, publishTrust: true, authorizationByPermission: { "probe.write": "direct" } });
  t.after(directOnGuarded.close);
  assert.equal((await directOnGuarded.send({ mode: "ok" })).status, 403);
  assert.equal(directOnGuarded.authorizeCalls.length, 1);
  // An override for another permission leaves this one on the mount default.
  const unrelated = await serve({ allowed: false, publishTrust: true, direct: true, authorizationByPermission: { "probe.other": "guarded" } });
  t.after(unrelated.close);
  assert.equal((await unrelated.send({ mode: "ok" })).status, 403);
});

// rv1123e K1-tovu #2: missing-principal deferral is a per-mount opt-in, for routes whose hand-written
// version refused a bad body before reading the session. Every other mount keeps the old order.
test("the forwardRejection opt-in registers through asyncRoute, as the hand-written routes did, and answers as before", async (t) => {
  const plain = await serve();
  t.after(plain.close);
  const forwarded = await serve({ forwardRejection: true });
  t.after(forwarded.close);
  assert.deepEqual(plain.probeHandlerName(), ["<anonymous>"]);
  assert.deepEqual(forwarded.probeHandlerName(), ["forwardRejection"]);
  assert.deepEqual(await forwarded.send({ mode: "ok" }), { status: 201, body: { done: true } });
  const crashed = await forwarded.send({ mode: "crash" });
  assert.equal(crashed.status, 500);
  assert.equal(crashed.body.code, "INTERNAL_ERROR");
  assert.deepEqual(forwarded.calls, ["ok", "crash"]);
});

test("without the deferral opt-in a missing session fails before parse, as before", async (t) => {
  const s = await serve({ noPrincipal: true });
  t.after(s.close);
  const malformed = await s.send({ mode: "parse" });
  assert.equal(malformed.status, 500);
  assert.equal(malformed.body.code, "INTERNAL_ERROR");
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.authorizeCalls, []);
});

test("with the deferral opt-in a malformed body keeps its 400 and a valid one stops before side effects", async (t) => {
  const s = await serve({ noPrincipal: true, deferMissingPrincipal: true });
  t.after(s.close);
  assert.deepEqual(await s.send({ mode: "parse" }), { status: 400, body: { error: "mode is invalid", code: "BAD_REQUEST" } });
  const valid = await s.send({ mode: "ok" });
  assert.equal(valid.status, 500);
  assert.equal(valid.body.code, "INTERNAL_ERROR");
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.authorizeCalls, []);
});

test("an unexpected failure is the redacted admin 500 and the visitor-safe public 500", async (t) => {
  const s = await serve();
  t.after(s.close);
  const admin = await s.send({ mode: "crash" });
  assert.equal(admin.status, 500);
  assert.equal(admin.body.code, "INTERNAL_ERROR");
  assert.match(admin.body.errorId, /\S/);
  assert.doesNotMatch(JSON.stringify(admin.body), /secret driver detail|site\.sqlite/);
  const visitor = await fetch(`${s.base}/public/probe`);
  const body = await visitor.json() as { error: string; errorId: string };
  assert.equal(visitor.status, 500);
  assert.equal(body.error, "The site couldn’t load the probe.");
  assert.match(body.errorId, /\S/);
  assert.deepEqual(Object.keys(body).sort(), ["error", "errorId"]);
});


test("bound admin mounts use one site reporter without changing the failure envelope", async (t) => {
  const fixture = createRouteIncidentReporter();
  const operations: unknown[] = [];
  const errors = { ...fixture.errors, observability: { trackOperation: (required: unknown) => { operations.push(required); return NOOP_OPERATION_TRACKER; } } };
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "caller", kind: "user" }; res.locals.failureReporter = fixture.reporter; next(); });
  mountAdminJsonRoute({ app, errors, spec: probeRoute([]), deps: { probe: true, workspaceId: "local", authorize: async () => ({ allowed: true, reason: "ok" }) } as never });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once("listening", resolve));
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/v1/workspaces/local/probe`, { method: "POST" });
  assert.equal(response.status, 201);
  await response.body?.cancel();
  assert.equal(operations.length, 1);
  const failure = new Error("private driver canary");
  const failedApp = express();
  failedApp.use((_req, res, next) => { res.locals.principal = { id: "caller" }; next(); });
  mountAdminJsonRoute({ app: failedApp, errors, spec: defineJsonRoute<void, never, object, { id: string }>({ method: "get", path: "/bound", parse: () => ok({ value: undefined }), handle: async () => { throw failure; } }), deps: { workspaceId: "local", authorize: async () => ({ allowed: true, reason: "ok" }) } });
  const failedServer = failedApp.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => failedServer.close(resolve)));
  await new Promise((resolve) => failedServer.once("listening", resolve));
  const failed = await fetch(`http://127.0.0.1:${(failedServer.address() as AddressInfo).port}/bound`);
  const body = await failed.json();
  assert.equal(failed.status, 500);
  assert.equal(body.code, "INTERNAL_ERROR");
  assert.equal(typeof body.error, "string");
  assert.equal(body.errorId, fixture.entries[0]?.meta?.errorId);
  assert.equal(fixture.entries.length, 1);
  assert.doesNotMatch(JSON.stringify(body), /private driver canary/);
});

test("an opted-in admin rejection still reaches Express error middleware", async (t) => {
  const fixture = createRouteIncidentReporter();
  const failure = Object.assign(new Error("unclaimed"), { status: 422 });
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "caller" }; next(); });
  mountAdminJsonRoute({ app, errors: fixture.errors, spec: defineJsonRoute<void, never, object, { id: string }>({ method: "get", path: "/forwarded", parse: () => ok({ value: undefined }), handle: async () => { throw failure; } }), deps: { workspaceId: "local", authorize: async () => ({ allowed: true, reason: "ok" }) } }, { forwardUncaughtErrors: true });
  let forwarded: unknown;
  const middleware: ErrorRequestHandler = (error, _req, res, _next) => { forwarded = error; res.status(error.status).json({ error: "host-selected" }); };
  app.use(middleware);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once("listening", resolve));
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/forwarded`);
  assert.deepEqual({ status: response.status, body: await response.json() }, { status: 422, body: { error: "host-selected" } });
  assert.equal(forwarded, failure);
  assert.equal(fixture.entries.length, 0);
});

// Mutation: drop the claimed-answer override in forwardUnlessClaimed (failureFor would then run twice).
test("an opted-in admin mount answers a failure its failureFor claims itself, asking failureFor once", async (t) => {
  const fixture = createRouteIncidentReporter();
  const claimedError = new Error("note disk full");
  const asked: unknown[] = [];
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "caller" }; next(); });
  mountAdminJsonRoute({ app, errors: fixture.errors, spec: defineJsonRoute<void, never, object, { id: string }>({ method: "get", path: "/claimed", parse: () => ok({ value: undefined }), handle: async () => { throw claimedError; } }), deps: { workspaceId: "local", authorize: async () => ({ allowed: true, reason: "ok" }) } }, {
    forwardUncaughtErrors: true,
    failureFor: (error) => { asked.push(error); return error === claimedError ? { operation: "probe:claimed", message: "The note could not be saved." } : undefined; },
  });
  let forwarded: unknown;
  const middleware: ErrorRequestHandler = (error, _req, res, _next) => { forwarded = error; res.status(418).json({ error: "host-selected" }); };
  app.use(middleware);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.once("listening", resolve));
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/claimed`);
  const body = await response.json() as { error: string; errorId: string };
  assert.equal(response.status, 500);
  assert.equal(body.error, `The note could not be saved. (error ${String(fixture.entries[0]?.meta?.errorId)})`);
  assert.equal(body.errorId, fixture.entries[0]?.meta?.errorId);
  assert.equal(fixture.entries.length, 1);
  assert.equal(forwarded, undefined);
  assert.deepEqual(asked, [claimedError]);
});

// Mutation: `reporter ?? failureReporterOf({ res })` to `reporter!` on the route-copy path.
test("ports built without a reporter report an unexpected failure to the response's own failure reporter", () => {
  const recorded: Array<{ operation: string }> = [];
  const { res, written } = captureRes({ locals: { failureReporter: { record: (input: { operation: string }) => { recorded.push({ operation: input.operation }); return { errorId: "err-local" }; } } } });
  createAdminJsonRoutePorts({ failure: { operation: "routes/probe", code: "INTERNAL_ERROR" } }).onError!({ res: res as never, error: new Error("db locked") });
  assert.equal(written.status, 500);
  assert.deepEqual(recorded.map(entry => entry.operation), ["routes/probe"]);
  assert.equal((written.body as { errorId?: string }).errorId, "err-local");
});

// Mutation: the shared-instance condition forced to true (every mount would get its own ports).
test("an uncustomized workspace mount without a reporter shares the default admin ports; a deployment-level path does not", () => {
  assert.equal(adminPortsFor({ path: "/api/admin/v1/workspaces/:workspaceId/probe", options: { failure: undefined } }), adminJsonRoutePorts);
  assert.notEqual(adminPortsFor({ path: "/api/admin/v1/database/probe", options: {} }), adminJsonRoutePorts);
  assert.notEqual(adminPortsFor({ path: "/api/admin/v1/workspaces/:workspaceId/probe", options: { failure: { operation: "routes/probe" } } }), adminJsonRoutePorts);
});

// Mutation: drop the requireSameOrigin refusal in mountPublicJsonRoute (the route would mount with no origin policy).
test("a public JSON route that asks for same-origin writes is refused at registration and mounts nothing", async (t) => {
  const app = express();
  assert.throws(() => mountPublicJsonRoute({ errors: createRouteIncidentReporter().errors, app, deps: {}, failure: { operation: "public:probe", visitorError: "Try again." },
    spec: { ...defineJsonRoute<void, { ok: true }, object>({ method: "post", path: "/public/same-origin", parse: () => ok({ value: undefined }), handle: async () => ok({ value: { ok: true as const } }) }), requireSameOrigin: true } }),
  { message: "public JSON route /public/same-origin: requireSameOrigin needs the host's origin context" });
  const server = await listen({ app });
  t.after(server.close);
  assert.equal((await fetch(`${server.base}/public/same-origin`, { method: "POST", body: "{}" })).status, 404);
});

test("Tovu's binding preserves the absent workspace ID fallback and default 404 envelope", () => {
  const raw: RouteInputContext = { params: {}, query: {}, body: {} };
  const deps = { workspaceId: "", authorize: async () => ({ allowed: true, reason: "ok" }) };
  assert.doesNotThrow(() => adminJsonRoutePorts.workspace({ raw, deps }));
  assert.throws(() => adminJsonRoutePorts.workspace({ raw, deps: { ...deps, workspaceId: "local" } }), error => {
    assert.ok(error instanceof RouteRefusalError);
    assert.deepEqual(error.response, { status: 404, body: { error: "workspace was not found" } });
    return true;
  });
});

test("operation-copy failures without a bound reporter use the response reporter and correlate its ID", () => {
  const error = new Error("private database failure");
  const recorded: unknown[][] = [];
  const { res, written } = captureRes({ locals: { failureReporter: {
    record: (input: { operation: string; error: unknown }, options: object = {}) => {
      recorded.push([input, options]);
      return { errorId: "ERR-0000-0000-0000-0009" };
    },
  } } });
  createAdminJsonRoutePorts({ failureCopy: "operation", failure: {
    operation: "probe:save", message: "The probe could not be saved.",
  } }).onError!({ res: res as never, error });
  assert.equal(written.status, 500);
  assert.deepEqual(recorded, [[{ operation: "probe:save", step: "probe:save", error }, {}]]);
  const body = written.body as { errorId: string; error: string; code: string };
  assert.equal(body.errorId, "ERR-0000-0000-0000-0009");
  assert.equal(body.code, "INTERNAL_ERROR");
  assert.equal(body.error, "The probe could not be saved. (error ERR-0000-0000-0000-0009)");
  assert.doesNotMatch(JSON.stringify(body), /private database failure/);
});

test("a public JSON mount ignores workspaceId when its path has no workspace parameter", async t => {
  const app = express();
  const spec = defineJsonRoute<void, { title: string }, object>({
    method: "get", path: "/public/site-title",
    parse: () => ok({ value: undefined }),
    handle: async () => ok({ value: { title: "The public site" } }),
  });
  mountPublicJsonRoute({ app, spec, deps: {}, workspaceId: "local",
    errors: createRouteIncidentReporter().errors,
    failure: { operation: "public:site-title", visitorError: "Could not load the title." },
  });
  const server = await listen({ app });
  t.after(server.close);
  assert.deepEqual(await server.call("/public/site-title"), { status: 200, body: { title: "The public site" } });
});
