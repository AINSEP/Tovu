import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { extractHandler } from "./helpers/extract-handler.js";

test("extractHandler picks the route by method when two verbs share a path", () => {
  const app = express();
  const read = () => {};
  const remove = () => {};
  app.get("/things/:id", read);
  app.delete("/things/:id", remove);

  assert.equal(extractHandler(app, "delete", "/things/:id"), remove);
  assert.equal(extractHandler(app, "get", "/things/:id"), read);
  assert.throws(() => extractHandler(app, "post", "/things/:id"), /POST route/);
});
