import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import type { RouteInputContext, ServerApiError } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import type { RouteMountOptions } from "@jini-ai/http-kit";

import { createCapturingResponse } from "#src/server/__tests__/helpers/http-test-server";
import { dispatchHttpRequest } from "#src/server/__tests__/helpers/in-process-http";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import {
  createPublicJsonRoutePorts,
  preflightReadHeaders,
  routeMountOptionsFor,
  routeRequestFactsFor,
  writeReturnedFailure,
} from "../route-mount-support.js";

test("mount options omit absent opt-ins and retain each supplied parser and dependency binder", () => {
  const bodyParsers = Object.freeze([express.json()]);
  const requestDeps: RouteMountOptions<object>["requestDeps"] = ({ deps }) => deps;
  assert.deepEqual(routeMountOptionsFor({}), {});
  assert.deepEqual(routeMountOptionsFor({ bodyParsers: undefined, requestDeps: undefined }), {});
  assert.deepEqual(routeMountOptionsFor({ bodyParsers }), { bodyParsers });
  assert.deepEqual(routeMountOptionsFor({ requestDeps }), { requestDeps });
  const combined = routeMountOptionsFor({ bodyParsers, requestDeps });
  assert.equal(combined.bodyParsers, bodyParsers);
  assert.equal(combined.requestDeps, requestDeps);
  assert.deepEqual(Object.keys(combined).sort(), ["bodyParsers", "requestDeps"]);
  assert.deepEqual(routeMountOptionsFor({ bodyParsers: [] }), { bodyParsers: [] });
});

test("preflight header opt-ins are absent without a preflight, including when the spec declares headers", () => {
  assert.deepEqual(preflightReadHeaders({ spec: {}, preflight: undefined }), {});
  assert.deepEqual(preflightReadHeaders({ spec: { readHeaders: ["x-spec"] }, preflight: undefined }), {});
});

test("preflight headers merge in order, lowercase and deduplicate without mutating either declaration", () => {
  const spec = { readHeaders: Object.freeze(["x-spec", "authorization"]) };
  const readHeaders = Object.freeze(["AUTHORIZATION", "X-Preflight", "x-preflight", "X-Last"]);
  const preflight = { readHeaders, check: () => assert.fail("collecting header names must not run the check") };
  assert.deepEqual(preflightReadHeaders({ spec, preflight }), {
    readHeaders: ["x-spec", "authorization", "x-preflight", "x-last"],
  });
  assert.deepEqual(preflightReadHeaders({ spec: {}, preflight }), {
    readHeaders: ["authorization", "x-preflight", "x-last"],
  });
  assert.deepEqual(preflightReadHeaders({ spec: {}, preflight: { ...preflight, readHeaders: [] } }), { readHeaders: [] });
  assert.deepEqual(spec.readHeaders, ["x-spec", "authorization"]);
  assert.deepEqual(readHeaders, ["AUTHORIZATION", "X-Preflight", "x-preflight", "X-Last"]);
});

test("returned failures omit undefined details and retain only the flat public error fields", () => {
  const { res, capture } = createCapturingResponse();
  writeReturnedFailure({ res, status: 422, error: {
    code: "INVALID_DATE", message: "Choose a valid date.", details: undefined, retryable: true, requestId: "internal-only",
  } });
  assert.equal(capture.statusCode, 422);
  assert.deepEqual(capture.jsonBody, { error: "Choose a valid date.", code: "INVALID_DATE" });
});

for (const details of [null, false, 0, "", { field: "publishedAfter" }] satisfies ServerApiError["details"][]) {
  test(`returned failures preserve explicit details ${JSON.stringify(details)}`, () => {
    const { res, capture } = createCapturingResponse();
    writeReturnedFailure({ res, status: 409, error: { code: "CONFLICT", message: "Revision changed.", details } });
    assert.equal(capture.statusCode, 409);
    assert.deepEqual(capture.jsonBody, { error: "Revision changed.", code: "CONFLICT", details });
  });
}

test("public workspace guards refuse a missing param rather than accepting the string undefined", () => {
  const ports = createPublicJsonRoutePorts({ operation: "public:read", visitorError: "Could not load.", workspaceId: "undefined" });
  assert.ok(ports.workspace);
  const workspace = ports.workspace;
  const raw: RouteInputContext = { params: {}, query: {}, body: undefined };
  assert.throws(() => workspace({ raw, deps: {} }), (error: unknown) => {
    assert.ok(error instanceof RouteRefusalError);
    assert.deepEqual(error.response, { status: 404, body: { error: "workspace was not found" } });
    return true;
  });
  assert.equal(workspace({ raw: { ...raw, params: { workspaceId: "undefined" } }, deps: {} }), undefined);
  assert.equal(createPublicJsonRoutePorts({ operation: "public:read", visitorError: "Could not load." }).workspace, undefined);
});

test("public refusals keep their exact status and body and never record an incident", () => {
  const seen: Parameters<ErrorReporter["record"]>[] = [];
  const reporter: Pick<ErrorReporter, "record"> = {
    record: (required, optional) => { seen.push([required, optional]); return { errorId: "ERR-7E57-0000-0000-0042" }; },
  };
  const ports = createPublicJsonRoutePorts({ operation: "public:read", visitorError: "Could not load.", status: 503 }, { reporter });
  const { res, capture } = createCapturingResponse();
  const body = { error: "Try again later.", code: "RATE_LIMITED", details: { retryAfter: 7 } };
  assert.ok(ports.onError);
  ports.onError({ res, error: new RouteRefusalError({ status: 429, body }) });
  assert.equal(capture.statusCode, 429);
  assert.deepEqual(capture.jsonBody, { error: "Try again later.", code: "RATE_LIMITED", details: { retryAfter: 7 } });
  assert.deepEqual(seen, []);
});

test("public incidents prefer the injected reporter, use the configured status and reveal only safe copy and its ID", () => {
  const seen: Parameters<ErrorReporter["record"]>[] = [];
  const reporter: Pick<ErrorReporter, "record"> = {
    record: (required, optional) => { seen.push([required, optional]); return { errorId: "ERR-7E57-0000-0000-0042" }; },
  };
  const fallback = createRouteIncidentReporter();
  const { res, capture } = createCapturingResponse();
  res.locals.failureReporter = fallback.reporter;
  const error = new Error("private driver detail /var/db/site.sqlite");
  const ports = createPublicJsonRoutePorts({ operation: "feed:load", visitorError: "The feed is temporarily unavailable.", status: 503 }, { reporter });
  assert.ok(ports.onError);
  ports.onError({ res, error });
  assert.deepEqual(seen, [[{ error, step: "feed:load", operation: "feed:load" }, {}]]);
  assert.deepEqual(fallback.entries, []);
  assert.equal(capture.statusCode, 503);
  assert.deepEqual(capture.jsonBody, { error: "The feed is temporarily unavailable.", errorId: "ERR-7E57-0000-0000-0042" });
});

test("public incidents use the response reporter and default to status 500 when neither is overridden", () => {
  const incidents = createRouteIncidentReporter();
  const { res, capture } = createCapturingResponse();
  res.locals.failureReporter = incidents.reporter;
  const ports = createPublicJsonRoutePorts({ operation: "feed:load", visitorError: "Could not load the feed." });
  assert.ok(ports.onError);
  ports.onError({ res, error: new Error("private detail") });
  assert.equal(capture.statusCode, 500);
  assert.deepEqual(capture.jsonBody, { error: "Could not load the feed.", errorId: "ERR-7E57-0000-0000-0000" });
  assert.equal(incidents.entries.length, 1);
  assert.equal(incidents.reports.length, 1);
});

test("servingOrigin is read lazily from the request while serialized facts keep their captured host", async () => {
  const app = express();
  app.get("/facts", (req, res) => {
    const facts = routeRequestFactsFor({ req });
    req.headers.host = "served.example:8081";
    res.json({ facts, servingOrigin: facts.servingOrigin });
  });
  const response = await dispatchHttpRequest({ app, method: "GET", url: "/facts", headers: { host: "captured.example:8080" } });
  assert.equal(response.status, 200);
  const body = JSON.parse(response.body) as { facts: Record<string, unknown>; servingOrigin: string };
  assert.equal(body.servingOrigin, "http://served.example:8081");
  assert.equal(body.facts.host, "captured.example:8080");
  assert.equal(body.facts.protocol, "http");
  assert.equal(Object.hasOwn(body.facts, "servingOrigin"), false);
});
