import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { dispatchHttpRequest } from "#src/server/__tests__/helpers/in-process-http";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { mountRoutes, startModule } from "../http-app/module-handles.js";
import type { RouteRegistration, ServerModuleHandle } from "../modules/types.js";

test("route-only modules receive the owning app and error ports once and need no startup hook", async () => {
  const app = express();
  const errors = createRouteIncidentReporter().errors;
  const registrations: RouteRegistration[] = [];
  const mod: ServerModuleHandle<RouteRegistration> = {
    name: "route-only",
    registerRoutes(input) {
      assert.equal(this, mod);
      registrations.push(input);
      input.app.get("/module-status", (_req, res) => res.status(202).json({ module: "route-only" }));
    },
  };

  mountRoutes({ app, mod, errors });
  startModule(mod);

  assert.deepEqual(registrations, [{ app, errors }]);
  assert.equal(registrations[0]!.app, app);
  assert.equal(registrations[0]!.errors, errors);
  const response = await dispatchHttpRequest({ app, method: "GET", url: "/module-status" });
  assert.equal(response.status, 202);
  assert.deepEqual(JSON.parse(response.body), { module: "route-only" });
});

test("subscription-only modules mount without routes and start exactly once on their own receiver", async () => {
  const app = express();
  const starts: string[] = [];
  const mod: ServerModuleHandle<RouteRegistration> = {
    name: "subscriptions",
    start() { assert.equal(this, mod); starts.push(this.name); },
  };
  app.get("/module-status", (_req, res) => res.json({ started: starts }));

  mountRoutes({ app, mod, errors: createRouteIncidentReporter().errors });
  assert.deepEqual(starts, []);
  startModule(mod);

  assert.deepEqual(starts, ["subscriptions"]);
  const response = await dispatchHttpRequest({ app, method: "GET", url: "/module-status" });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), { started: ["subscriptions"] });
});

test("route registration failures propagate unchanged so boot cannot silently omit a module", () => {
  const failure = new Error("route registration failed");
  let attempts = 0;
  const mod: ServerModuleHandle<RouteRegistration> = {
    name: "broken-routes",
    registerRoutes() { attempts++; throw failure; },
  };

  assert.throws(() => mountRoutes({ app: express(), mod, errors: createRouteIncidentReporter().errors }),
    error => error === failure);
  assert.equal(attempts, 1);
});

test("startup failures propagate unchanged without retrying the worker", () => {
  const failure = new Error("worker startup failed");
  let attempts = 0;
  const mod: ServerModuleHandle = {
    name: "broken-worker",
    start() { attempts++; throw failure; },
  };

  assert.throws(() => startModule(mod), error => error === failure);
  assert.equal(attempts, 1);
});
