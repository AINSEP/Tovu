import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";

import { bootAuthenticated, createCapturingResponse, extractRouteHandler } from "../helpers/http-test-server.js";
import { createRouteDeps } from "../../runtime/composition/app.js";
import { registerAuthRoutes, requireAdminSession } from "../../inbound/admin-http/dev-auth.js";
import { registerAdminDatabaseRestorePointsCreateRoute, registerAdminDatabaseRestorePointsListRoute } from "../../runtime/composition/modules/database-recovery.js";
import type { RouteDeps } from "../../routes/types.js";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";

/**
 * @file design-spec.md §3.8 backend-gap closure — route-level tests for Database's restore-points
 * list + create HTTP surface (ADR-041 §2/REQ-22/AC-26/AC-27), this dispatch. Exercises the real
 * `InMemoryDbOpsAdapter`/`InMemoryRestorePointsRepo` composition `server/runtime/composition/app.ts` wires.
 */
function buildTestApp(): { app: express.Express; deps: RouteDeps } {
  const deps: RouteDeps = createRouteDeps();
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));

  registerAdminDatabaseRestorePointsListRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  registerAdminDatabaseRestorePointsCreateRoute({ errors: createRouteIncidentReporter().errors, app, deps });
  return { app, deps };
}

test("restore-point mounts use the replacement authorizer, workspace, clock, database and repository", async () => {
  const deps = createRouteDeps(), replacement = createRouteDeps();
  const originalRepo = deps.restorePointsRepo;
  deps.authorize = async () => ({ allowed: false, reason: "old policy" });
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "recovery-owner" }; next(); });
  const errors = createRouteIncidentReporter().errors;
  registerAdminDatabaseRestorePointsCreateRoute({ app, deps, errors });
  registerAdminDatabaseRestorePointsListRoute({ app, deps, errors });

  const authorizations: unknown[] = [], captures: unknown[] = [];
  deps.authorize = async input => { authorizations.push(input); return { allowed: true, reason: "new policy" }; };
  deps.workspaceId = "replacement-site";
  deps.clock = { nowIso: () => "2026-11-01T12:00:00.000Z", nowMs: () => 1793534400000 };
  deps.restorePointsRepo = replacement.restorePointsRepo;
  deps.dbOps = replacement.dbOps;
  deps.dbOps.captureRestorePoint = async input => {
    captures.push(input); return { artifactRef: "/snapshots/replacement.db", watermarkAtCapture: 91 };
  };
  const created = await dispatchJsonRequest(app, "POST", "/api/admin/v1/database/restore-points", {
    trigger: "before-import", idempotencyKey: "replacement-capture",
  });
  assert.equal(created.status, 201);
  const { restorePoint } = created.body as { restorePoint: { id: string; costClass: string; kind: string } };
  assert.deepEqual({ costClass: restorePoint.costClass, kind: restorePoint.kind }, { costClass: "cheap", kind: "file-snapshot" });
  assert.deepEqual(await dispatchJsonRequest(app, "GET", "/api/admin/v1/database/restore-points"), { status: 200, body: { items: [{
    id: restorePoint.id, trigger: "before-import", costClass: "cheap", kind: "file-snapshot", watermarkAtCapture: 91,
    createdAt: "2026-11-01T12:00:00.000Z", artifactRef: "/snapshots/replacement.db",
  }] } });
  assert.deepEqual(await originalRepo.list(), []);
  assert.deepEqual(captures, [{ scopeId: "replacement-site" }]);
  assert.deepEqual(authorizations, [
    { principalId: "recovery-owner", permission: "backup.create", workspaceId: "replacement-site", entityType: "restore-point" },
    { principalId: "recovery-owner", permission: "database.read", workspaceId: "replacement-site", entityType: "restore-point" },
  ]);
});

test("database restore-points routes: create -> list golden path, persists the real captured watermark (REQ-22/AC-26/AC-27)", async (t) => {
  const { app, deps } = buildTestApp();
  deps.dbOps.captureRestorePoint = async () => ({ artifactRef: "/snapshots/known.db", watermarkAtCapture: 73 });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const createRes = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ trigger: "manual" }),
  });
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as { restorePoint: { id: string; costClass: string; kind: string } };
  assert.equal(created.restorePoint.costClass, "cheap");
  assert.equal(created.restorePoint.kind, "file-snapshot");

  const listRes = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, { headers: { cookie } });
  assert.equal(listRes.status, 200);
  const listed = (await listRes.json()) as { items: Array<{ id: string; watermarkAtCapture: number | null; artifactRef: string; trigger: string }> };
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].id, created.restorePoint.id);
  assert.equal(listed.items[0].trigger, "manual");
  // The route persists the real `dbOps.captureRestorePoint()` result, not a fabricated value.
  assert.equal(listed.items[0].watermarkAtCapture, 73);
  assert.equal(listed.items[0].artifactRef, "/snapshots/known.db");
});

test("database restore-points routes: an empty site lists zero restore points, not an error", async (t) => {
  const { app } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { items: unknown[] };
  assert.deepEqual(body.items, []);
});

test("database restore-points routes: GET is 403 for a caller without database.read", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const deps: RouteDeps = { ...createRouteDeps(), authorize: async () => ({ allowed: false, reason: "insufficient role" }) };
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));
  registerAdminDatabaseRestorePointsListRoute({ errors: routeErrors, app, deps });
  registerAdminDatabaseRestorePointsCreateRoute({ errors: routeErrors, app, deps });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, { headers: { cookie } });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { code?: string; details?: { permission?: string; reason?: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.equal(body.details?.permission, "database.read");
  assert.equal(body.details?.reason, "insufficient role");
});

test("database restore-points routes: POST is 403 for a caller without backup.create", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const deps: RouteDeps = { ...createRouteDeps(), authorize: async () => ({ allowed: false, reason: "insufficient role" }) };
  let captureCalls = 0;
  const capture = deps.dbOps.captureRestorePoint.bind(deps.dbOps);
  deps.dbOps.captureRestorePoint = async (input) => {
    captureCalls += 1;
    return capture(input);
  };
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));
  registerAdminDatabaseRestorePointsListRoute({ errors: routeErrors, app, deps });
  registerAdminDatabaseRestorePointsCreateRoute({ errors: routeErrors, app, deps });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ trigger: "manual" }),
  });
  assert.equal(res.status, 403);
  const body = (await res.json()) as { code?: string; details?: { permission?: string } };
  assert.equal(body.code, "FORBIDDEN");
  assert.equal(body.details?.permission, "backup.create");
  assert.equal(captureCalls, 0);
  assert.deepEqual(await deps.restorePointsRepo.list(), []);
});

test("database restore-points routes: GET 500s with the concealed incident envelope (no thrown message) when the repo explodes", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const deps: RouteDeps = createRouteDeps();
  deps.restorePointsRepo.list = async () => {
    throw new Error("disk read failure");
  };
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));
  registerAdminDatabaseRestorePointsListRoute({ errors: routeErrors, app, deps });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, { headers: { cookie } });
  assert.equal(res.status, 500);
  // 88f429c25: the shared envelope conceals the cause behind an incident id.
  assertAdminResponse({ actual: await res.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The database information could not be loaded.", action: "Try loading them again. If it still fails, copy details and report this problem.", step: "Load database information" } });
});

test("database restore-points routes: GET 500s with a generic message when a non-Error is thrown", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const deps: RouteDeps = createRouteDeps();
  deps.restorePointsRepo.list = async () => {
    // eslint-disable-next-line @typescript-eslint/no-throw-literal
    throw "not-an-error-instance";
  };
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));
  registerAdminDatabaseRestorePointsListRoute({ errors: routeErrors, app, deps });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, { headers: { cookie } });
  assert.equal(res.status, 500);
  assertAdminResponse({ actual: await res.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The database information could not be loaded.", action: "Try loading them again. If it still fails, copy details and report this problem.", step: "Load database information" } });
});

test("database restore-points routes: POST defaults trigger to 'manual' and mints its own idempotencyKey when the body omits both", async (t) => {
  const { app, deps } = buildTestApp();
  let captureCalls = 0;
  const capture = deps.dbOps.captureRestorePoint.bind(deps.dbOps);
  deps.dbOps.captureRestorePoint = async (input) => {
    captureCalls += 1;
    return capture(input);
  };
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const ids: string[] = [];
  for (let n = 0; n < 2; n += 1) {
    const res = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 201);
    const created = (await res.json()) as { restorePoint: { id: string } };
    ids.push(created.restorePoint.id);
  }
  assert.notEqual(ids[0], ids[1]);
  assert.equal(captureCalls, 2);
  const listRes = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, { headers: { cookie } });
  assert.equal(listRes.status, 200);
  const listed = (await listRes.json()) as { items: Array<{ id: string; trigger: string }> };
  assert.deepEqual(listed.items.map((item) => item.id).sort(), [...ids].sort());
  assert.deepEqual(listed.items.map((item) => item.trigger), ["manual", "manual"]);
});

test("database restore-points routes: POST accepts a caller-supplied idempotencyKey and persists it", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ trigger: "manual", idempotencyKey: "caller-key-1" }),
  });
  assert.equal(res.status, 201);
  const created = (await res.json()) as { restorePoint: { id: string } };

  const found = await deps.restorePointsRepo.findByIdempotencyKey("caller-key-1");
  assert.equal(found?.restorePointId, created.restorePoint.id);
});

test("database restore-points routes: POST 400s (ValidationError) for an 'expensive' site without costAck, and 201s once acknowledged", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const deps: RouteDeps = createRouteDeps();
  deps.dbOps.getCapabilities = async () => ({ restorePoint: { costClass: "expensive", kind: "logical-dump" } });
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));
  registerAdminDatabaseRestorePointsCreateRoute({ errors: routeErrors, app, deps });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const refused = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ trigger: "manual" }),
  });
  assert.equal(refused.status, 400);
  // Jini keeps spec ids out of caller-facing text (owner decision INV-06, see 8995108cc).
  assert.deepEqual(await refused.json(), {
    error: "an 'expensive' restore point requires an explicit costAck; the confirmer must acknowledge the cost/disk estimate first",
    code: "VALIDATION_ERROR",
  });

  const acked = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ trigger: "manual", costAck: true }),
  });
  assert.equal(acked.status, 201);
  const body = (await acked.json()) as { restorePoint: { id: string; costClass: string; kind: string } };
  assert.equal(body.restorePoint.costClass, "expensive");
  // The capability's real kind, not a hardcoded "file-snapshot" — returned AND persisted.
  assert.equal(body.restorePoint.kind, "logical-dump");
  const [persisted] = await deps.restorePointsRepo.list();
  assert.deepEqual([persisted?.id, persisted?.kind], [body.restorePoint.id, "logical-dump"]);
});

test("database restore-points routes: POST 409s (RestorePointUnavailableError) when the site's dbOps reports 'unavailable'", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const deps: RouteDeps = createRouteDeps();
  deps.dbOps.getCapabilities = async () => ({ restorePoint: { costClass: "unavailable", kind: "file-snapshot" } });
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));
  registerAdminDatabaseRestorePointsCreateRoute({ errors: routeErrors, app, deps });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ trigger: "manual" }),
  });
  assert.equal(res.status, 409);
  const body = (await res.json()) as { code?: string };
  assert.equal(body.code, "RESTORE_POINT_UNAVAILABLE");
});

test("database restore-points routes: POST 500s with the concealed incident envelope (no thrown message) when persistence fails after a successful capture", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const deps: RouteDeps = createRouteDeps();
  deps.restorePointsRepo.save = async () => {
    throw new Error("save failed");
  };
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));
  registerAdminDatabaseRestorePointsCreateRoute({ errors: routeErrors, app, deps });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ trigger: "manual" }),
  });
  assert.equal(res.status, 500);
  // 88f429c25: the shared envelope conceals the cause behind an incident id.
  assertAdminResponse({ actual: await res.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The database operation could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "database operation" } });
});

test("database restore-points routes: POST is idempotent — a repeat idempotencyKey returns the original restore point without capturing or persisting again (AC-11)", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  let captureCalls = 0;
  const originalCapture = deps.dbOps.captureRestorePoint.bind(deps.dbOps);
  deps.dbOps.captureRestorePoint = async (input) => {
    captureCalls += 1;
    return originalCapture(input);
  };

  const first = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ trigger: "manual", idempotencyKey: "dup-key-1" }),
  });
  assert.equal(first.status, 201);
  const firstBody = (await first.json()) as { restorePoint: { id: string; costClass: string; kind: string } };
  assert.equal(captureCalls, 1);

  const second = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ trigger: "manual", idempotencyKey: "dup-key-1" }),
  });
  assert.equal(second.status, 201);
  const secondBody = (await second.json()) as { restorePoint: { id: string; costClass: string; kind: string } };

  // The repeat call must not re-run the real (costly) capture, and must return the ORIGINAL
  // restore point rather than minting a second one.
  assert.equal(captureCalls, 1, "a repeat idempotencyKey must not trigger a second capture");
  assert.deepEqual(secondBody, firstBody);

  const listRes = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, { headers: { cookie } });
  const listed = (await listRes.json()) as { items: unknown[] };
  assert.equal(listed.items.length, 1, "a repeat idempotencyKey must not persist a second ledger row");
});

test("database restore-points routes: POST 500s with a generic message when a non-Error is thrown", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const deps: RouteDeps = createRouteDeps();
  deps.dbOps.getCapabilities = async () => {
    // eslint-disable-next-line @typescript-eslint/no-throw-literal
    throw "not-an-error-instance";
  };
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  app.use("/api/admin", requireAdminSession(deps));
  registerAdminDatabaseRestorePointsCreateRoute({ errors: routeErrors, app, deps });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);

  const res = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ trigger: "manual" }),
  });
  assert.equal(res.status, 500);
  assertAdminResponse({ actual: await res.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The database operation could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "database operation" } });
});


test("restore-point retry refuses an inconsistent idempotency lookup before capturing", async (t) => {
  const { app, deps } = buildTestApp();
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  t.mock.method(deps.restorePointsRepo, "findByIdempotencyKey", async () => ({ restorePointId: "lost-snapshot", idempotencyKey: "retry" }));
  t.mock.method(deps.restorePointsRepo, "list", async () => []);
  const capture = t.mock.method(deps.dbOps, "captureRestorePoint");
  const save = t.mock.method(deps.restorePointsRepo, "save");
  const response = await fetch(`${baseUrl}/api/admin/v1/database/restore-points`, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ idempotencyKey: "retry" }),
  });
  assert.equal(response.status, 500);
  // The integrity breach stays an INTERNAL_ERROR 500, now concealed behind the shared incident envelope.
  assertAdminResponse({ actual: await response.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: { message: "The database operation could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "database operation" } });
  assert.equal(capture.mock.callCount(), 0);
  assert.equal(save.mock.callCount(), 0);
});

/** `rawBody ?? {}`: real body-parser always assigns `req.body`, so a hand-built request with no
 *  `body` key is the only way to reach the guard (same convention as `content-types-routes.test.ts`). */
test("database restore-points routes: POST with no body at all mints a 'manual' restore point, not a crash", async () => {
  const { app, deps } = buildTestApp();
  await deps.identityReady;
  const ownerUser = await deps.userRepo.findByUsername({ workspaceId: deps.workspaceId, username: "admin" });
  assert.ok(ownerUser, "expected the seeded admin user");
  const ownerPrincipal = await deps.principalRepo.findById({ workspaceId: deps.workspaceId, id: ownerUser.principalId });
  assert.ok(ownerPrincipal, "expected the seeded admin principal");

  const handler = extractRouteHandler(app, "post", "/api/admin/v1/database/restore-points");
  const { res, capture } = createCapturingResponse();
  res.locals.principal = ownerPrincipal;
  await handler({ params: {} }, res);

  assert.equal(capture.statusCode, 201);
  const { restorePoint } = capture.jsonBody as { restorePoint: { id: string } };
  const listed = await deps.restorePointsRepo.list();
  assert.deepEqual(listed.map((row) => [row.id, row.trigger]), [[restorePoint.id, "manual"]]);
});
