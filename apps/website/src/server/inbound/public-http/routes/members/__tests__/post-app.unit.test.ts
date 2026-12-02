import assert from "node:assert/strict";
import test from "node:test";
import express, { type Request, type Response } from "express";
import { dispatchHttpRequest } from "#src/server/__tests__/helpers/in-process-http";
import { memberPostApp } from "../post-app.js";

test("the host view remains callable, inherits live app state and registers once behind preflight", async t => {
  const app = express(); const calls: string[] = [];
  const post = t.mock.method(app, "post");
  const preflight = ({ req }: { req: Request; res: Response }, run: () => unknown) => {
    calls.push("preflight"); if (req.get("x-refuse")) return req.res!.status(403).end(); return run();
  };
  const view = memberPostApp({ app, preflight });
  assert.equal(typeof view, "function");
  assert.equal(Object.getPrototypeOf(view), app);
  app.locals.state = "live";
  assert.equal(view.locals.state, "live");
  view.post("/verify", (req, res) => { calls.push("handler"); res.json({ state: req.app.locals.state }); });
  assert.equal(post.mock.callCount(), 1);
  assert.equal(post.mock.calls[0].arguments[0], "/verify");
  const allowed = await dispatchHttpRequest({ app: view, method: "POST", url: "/verify" });
  assert.equal(allowed.status, 200); assert.deepEqual(JSON.parse(allowed.body), { state: "live" });
  assert.deepEqual(calls, ["preflight", "handler"]);
  calls.length = 0;
  const denied = await dispatchHttpRequest({ app: view, method: "POST", url: "/verify", headers: { "x-refuse": "yes" } });
  assert.equal(denied.status, 403); assert.deepEqual(calls, ["preflight"]);
});
