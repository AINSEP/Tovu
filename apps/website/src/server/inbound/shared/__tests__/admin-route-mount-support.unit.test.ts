import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { adminBrowserWriteOrigin, adminSameOriginWrites, registeringThroughAsyncRoute } from "../admin-route-mount-support.js";
import { requireRouteErrors, routeAdapterFor } from "../route-mount-support.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";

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

test("the async registrar keeps every body parser ahead of its awaited handler", async t => {
  const app = express();
  const order: string[] = [];
  const registrar = registeringThroughAsyncRoute({ app, method: "post" });
  registrar.post("/save", express.json(), (req, _res, next) => {
    order.push("first parser");
    assert.deepEqual(req.body, { title: "Edited title" });
    next();
  }, (_req, res, next) => {
    order.push("second parser");
    res.locals.savedTitle = "Edited title";
    next();
  }, async (req, res) => {
    await Promise.resolve();
    order.push("handler");
    res.status(201).json({ title: req.body.title, savedTitle: res.locals.savedTitle });
  });
  const origin = await startTestServer(app, t);
  const response = await fetch(`${origin}/save`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"title":"Edited title"}' });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { title: "Edited title", savedTitle: "Edited title" });
  assert.deepEqual(order, ["first parser", "second parser", "handler"]);
});

test("the async registrar forwards a rejected handler to Express error middleware", async t => {
  const app = express();
  const failure = new Error("save failed after await");
  const failures: unknown[] = [];
  registeringThroughAsyncRoute({ app, method: "patch" }).patch("/save", async () => {
    await Promise.resolve();
    throw failure;
  });
  const errorHandler: express.ErrorRequestHandler = (error, _req, res, _next) => {
    failures.push(error);
    res.status(503).json({ code: "SAVE_UNAVAILABLE", error: "Save is temporarily unavailable." });
  };
  app.use(errorHandler);
  const origin = await startTestServer(app, t);
  const response = await fetch(`${origin}/save`, { method: "PATCH" });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { code: "SAVE_UNAVAILABLE", error: "Save is temporarily unavailable." });
  assert.deepEqual(failures, [failure]);
});
