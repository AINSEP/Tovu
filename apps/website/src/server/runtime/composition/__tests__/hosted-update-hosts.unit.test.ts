import assert from "node:assert/strict";
import test from "node:test";
import { resolveProductRoot } from "#src/platform/site-dir/index";
import { deploysCommits } from "../site-deps/hosted-update.js";

test("only hosts whose own plugin declares commit deploys take hosted updates", () => {
  const productRoot = resolveProductRoot({});
  assert.deepEqual(["railway", "render", "fly", "vercel", "missing", "../railway", ""].map(host => deploysCommits(host, { productRoot })),
    [true, true, false, false, false, false, false]);
});
