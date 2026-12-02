import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import type { ErrorRequestHandler } from "express";
import { adminBrowserWriteOrigin, adminSameOriginWrites, registeringThroughAsyncRoute } from "../admin-route-mount-support.js";
import { requireRouteErrors, routeAdapterFor } from "../route-mount-support.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";

type Headers = Record<string, unknown>;
const decide = (policy: typeof adminBrowserWriteOrigin, headers: Headers | undefined) =>
  policy.originPolicy.isSameOrigin({ req: { headers } } as never);

test("admin browser writes pass only when Origin names this host and fetch metadata agrees", () => {
  assert.equal(decide(adminBrowserWriteOrigin, { origin: "http://admin.example.test", host: "admin.example.test" }), true);
  assert.equal(decide(adminBrowserWriteOrigin, { origin: "http://admin.example.test", host: "admin.example.test", "sec-fetch-site": "same-origin" }), true);
  assert.equal(decide(adminBrowserWriteOrigin, { origin: "http://evil.example.test", host: "admin.example.test" }), false, "cross-origin");
  assert.equal(decide(adminBrowserWriteOrigin, { origin: "http://admin.example.test", host: "admin.example.test", "sec-fetch-site": "cross-site" }), false, "fetch metadata disagrees");
  assert.equal(decide(adminBrowserWriteOrigin, { host: "admin.example.test" }), false, "no Origin is refused");
  assert.equal(decide(adminBrowserWriteOrigin, { origin: ["http://admin.example.test"], host: "admin.example.test" }), false, "a non-string header is not read as an origin");
  assert.equal(decide(adminBrowserWriteOrigin, undefined), false, "a request without headers is refused");
});

test("same-origin admin writes read the first value of a repeated header and refuse a missing header bag", () => {
  assert.equal(decide(adminSameOriginWrites, { origin: ["http://admin.example.test", "http://evil.example.test"], host: ["admin.example.test"] }), true);
  assert.equal(decide(adminSameOriginWrites, { origin: ["http://evil.example.test"], host: "admin.example.test" }), false);
  assert.equal(decide(adminSameOriginWrites, { origin: [42], host: "admin.example.test" }), false, "a non-string first value is no origin");
  assert.equal(decide(adminSameOriginWrites, undefined), false);
});

test("a bound mount without an origin policy fails closed; a given policy and the error ports pass through", () => {
  const errors = createRouteIncidentReporter().errors;
  const unbound = routeAdapterFor({ origin: undefined, errors }).adapter;
  assert.equal(unbound.errors, errors);
  assert.equal(unbound.originPolicy.isSameOrigin({ req: { headers: { origin: "http://admin.example.test", host: "admin.example.test" } } } as never), false);
  assert.equal(routeAdapterFor({ origin: adminSameOriginWrites, errors }).adapter.originPolicy, adminSameOriginWrites.originPolicy);
});

test("a mount without the site's route error reporter is refused by name; given ports pass through", () => {
  const errors = createRouteIncidentReporter().errors;
  assert.throws(() => requireRouteErrors({ path: "/api/admin/widgets", errors: undefined }),
    { message: /^route \/api\/admin\/widgets: mount needs the site's route error reporter/ });
  assert.equal(requireRouteErrors({ path: "/api/admin/widgets", errors }), errors);
});

test("async route registration keeps body middleware before the handler", async () => {
  const app = express();
  const stages: string[] = [];
  const registrar = registeringThroughAsyncRoute({ app, method: "post" });
  registrar.post("/write", (req, res, next) => {
    stages.push("parse");
    res.locals.parsedTitle = req.body.title.trim();
    next();
  }, async (_req, res) => {
    stages.push("handle");
    res.status(201).json({ title: res.locals.parsedTitle });
  });

  const response = await dispatchJsonRequest(app, "POST", "/write", { title: "  New title  " });

  assert.deepEqual(response, { status: 201, body: { title: "New title" } });
  assert.deepEqual(stages, ["parse", "handle"]);
});

test("async route registration forwards a rejected handler to error middleware once", async () => {
  const app = express();
  const error = new Error("write refused");
  const forwarded: unknown[] = [];
  const registrar = registeringThroughAsyncRoute({ app, method: "put" });
  registrar.put("/write", async () => {
    await Promise.resolve();
    throw error;
  });
  const respond: ErrorRequestHandler = (failure, _req, res, _next) => {
    forwarded.push(failure);
    res.status(503).json({ code: "WRITE_UNAVAILABLE", error: "The write could not complete." });
  };
  app.use(respond);

  const response = await dispatchJsonRequest(app, "PUT", "/write", { title: "New title" });

  assert.deepEqual(response, { status: 503, body: { code: "WRITE_UNAVAILABLE", error: "The write could not complete." } });
  assert.deepEqual(forwarded, [error]);
  assert.equal(forwarded[0], error);
});
