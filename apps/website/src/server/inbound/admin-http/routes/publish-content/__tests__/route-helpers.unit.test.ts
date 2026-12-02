import assert from "node:assert/strict";
import test from "node:test";
import express from "express";

import { createCapturingResponse } from "#src/server/__tests__/helpers/http-test-server";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { assertIncidentDiagnostics, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import { readRouteParam, rejectForeignWorkspace } from "#src/server/inbound/shared/route-guards";
import type { Response } from "express";
import { failureReporterOf, adminFailureResponse } from "#src/server/inbound/shared/admin-failure";

import {
  acceptOverwriteEntityKeys,
  OVERWRITE_REFUSED,
  respondWithPeerActionError,
} from "@jini-ai/cms/admin-http/routes/publish-content/peer-transport";

/** The Tovu peer-transport.ts adapter was removed (w2 A06 + the admin-http Tovu→Jini extraction); the
 *  push mounts in runtime/composition/admin-http/peer-push.ts now pass this exact wiring to the
 *  Jini writer. Rebuilt here so the test keeps pinning the host's private-500 copy and incident. */
function respondWithError({ res, err }: { res: Response; err: unknown }, { message }: { message?: string } = {}): void {
  respondWithPeerActionError({ err,
    json: (body, status) => { res.status(status).json(body); },
    incident: (error, facts) => adminFailureResponse({ error, reporter: failureReporterOf({ res }) }, facts),
    operation: "routes/publish-content/route-helpers",
    method: res.req?.method,
    route: typeof res.req?.route?.path === "string" ? res.req.route.path : undefined,
    discloseDetails: !res.req || !!res.locals?.principal,
  }, { message });
}

test("readRouteParam reads an absent or undefined param as an empty string, never the literal 'undefined'", () => {
  assert.equal(readRouteParam({ req: { params: {} }, name: "workspaceId" }), "");
  // Exercise an intentionally invalid request that Express would not normally supply.
  assert.equal(readRouteParam({ req: { params: { workspaceId: undefined as unknown as string } }, name: "workspaceId" }), "");
  assert.equal(readRouteParam({ req: { params: { peerId: "peer-1" } }, name: "peerId" }), "peer-1");
});

test("rejectForeignWorkspace sends the 404 for an absent workspace param", () => {
  const { res, capture } = createCapturingResponse();
  assert.equal(rejectForeignWorkspace({ req: { params: {} }, res, workspaceId: "ws" }), true);
  assert.deepEqual(capture, { statusCode: 404, jsonBody: { error: "workspace was not found" } });
});

test("rejectForeignWorkspace lets the matching workspace through without writing", () => {
  const { res, capture } = createCapturingResponse();
  assert.equal(rejectForeignWorkspace({ req: { params: { workspaceId: "ws" } }, res, workspaceId: "ws" }), false);
  assert.deepEqual(capture, { statusCode: 200, jsonBody: undefined });
});

const MALFORMED_TICKS_400 = { statusCode: 400, jsonBody: { error: "'overwriteEntityKeys' must be an array of strings", code: "VALIDATION_ERROR" } };
const allowAll = (_required: unknown, _optional = {}): boolean => true;

test("acceptOverwriteEntityKeys reads absent and null as 'force nothing' and sends nothing", () => {
  for (const raw of [undefined, null]) {
    const { res, capture } = createCapturingResponse();
    assert.equal(acceptOverwriteEntityKeys({ res, raw, mayOverwrite: allowAll }), null);
    assert.deepEqual(capture, { statusCode: 200, jsonBody: undefined });
  }
});

test("acceptOverwriteEntityKeys refuses a non-array, a non-string entry, and more than 1000 entries with the exact 400", () => {
  for (const raw of ["post:1", ["post:1", 2], Array.from({ length: 1001 }, (_, i) => `post:${i}`)]) {
    const { res, capture } = createCapturingResponse();
    assert.equal(acceptOverwriteEntityKeys({ res, raw, mayOverwrite: allowAll }), OVERWRITE_REFUSED);
    assert.deepEqual(capture, MALFORMED_TICKS_400);
  }
});

test("acceptOverwriteEntityKeys accepts exactly 1000 string entries", () => {
  const keys = Array.from({ length: 1000 }, (_, i) => `post:${i}`);
  const { res, capture } = createCapturingResponse();
  assert.deepEqual(acceptOverwriteEntityKeys({ res, raw: keys, mayOverwrite: allowAll }), keys);
  assert.deepEqual(capture, { statusCode: 200, jsonBody: undefined });
});

test("acceptOverwriteEntityKeys sends the exact 400 for malformed ticks and never asks the rule", (t) => {
  const { res, capture } = createCapturingResponse();
  const mayOverwrite = t.mock.fn(allowAll);
  const result = acceptOverwriteEntityKeys({ res, raw: "post:1", mayOverwrite });
  assert.equal(result, OVERWRITE_REFUSED);
  assert.equal(mayOverwrite.mock.callCount(), 0);
  assert.deepEqual(capture, { statusCode: 400, jsonBody: { error: "'overwriteEntityKeys' must be an array of strings", code: "VALIDATION_ERROR" } });
});

test("acceptOverwriteEntityKeys answers OVERWRITE_REFUSED when the route's rule refuses", () => {
  const { res } = createCapturingResponse();
  assert.equal(acceptOverwriteEntityKeys({ res, raw: ["post:1"], mayOverwrite: () => false }), OVERWRITE_REFUSED);
});

test("acceptOverwriteEntityKeys passes the read ticks to the rule and returns them when allowed", () => {
  const { res } = createCapturingResponse();
  const seen: Array<readonly string[] | null> = [];
  assert.deepEqual(acceptOverwriteEntityKeys({ res, raw: ["post:1"], mayOverwrite: ({ overwriteEntityKeys }, _options = {}) => { seen.push(overwriteEntityKeys); return true; } }), ["post:1"]);
  assert.equal(acceptOverwriteEntityKeys({ res, raw: undefined, mayOverwrite: ({ overwriteEntityKeys }, _options = {}) => { seen.push(overwriteEntityKeys); return true; } }), null);
  assert.deepEqual(seen, [["post:1"], null]);
});

test("respondWithError uses publishing read copy for a real RegExp route and records one private incident", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-01T00:00:00.000Z") });
  const incidents = createRouteIncidentReporter();
  const app = express();
  app.get(/^\/peer-failure$/, (_req, res) => {
    res.locals.principal = { id: "owner" };
    res.locals.failureReporter = incidents.reporter;
    // Express permits RegExp paths; only a string template belongs in failure-copy routing.
    respondWithError({ res, err: new Error("private peer diagnostic") });
  });

  const response = await dispatchJsonRequest(app, "GET", "/peer-failure");

  assertAdminResponse({ actual: response, expected: { status: 500, body: { error: "internal error", code: "INTERNAL_ERROR" } } }, {
    failure: {
      message: "The publishing information could not be loaded.",
      action: "Try loading them again. If it still fails, copy details and report this problem.",
      step: "Load publishing information",
    },
  });
  const body = response.body as { errorId: string; details: { failure: { time: string } } };
  assert.equal(body.errorId, "ERR-7E57-0000-0000-0000");
  assert.equal(body.details.failure.time, "2026-01-01T00:00:00.000Z");
  assert.equal(JSON.stringify(response.body).includes("private peer diagnostic"), false);
  assert.equal(incidents.reports.length, 1);
  assert.deepEqual(assertIncidentDiagnostics({ incidents, step: "routes/publish-content/route-helpers", diagnostics: [/private peer diagnostic/] }), [
    "ERR-7E57-0000-0000-0000",
  ]);
});
