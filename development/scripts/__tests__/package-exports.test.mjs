import { test } from "node:test";
import assert from "node:assert/strict";
import { listExportSubpaths, resolveExportTarget } from "../lib/package-exports.mjs";

// The general pattern comes first on purpose: the most specific key wins, not the last one listed.
const exportsMap = {
  ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
  "./*": { types: "./dist/*/index.d.ts", import: "./dist/*/index.js" },
  "./contracts/*": { import: "./dist/contracts/*.js" },
  "./contracts/__tests__/*": null,
  "./contracts/agents/*": null,
  "./data/*": "./data/*",
};
const files = [
  "./src/index.ts",
  "./src/memory/index.ts",
  "./src/memory/store.ts",
  "./src/contracts/events.ts",
  "./src/contracts/view.tsx",
  "./src/contracts/__tests__/fake.ts",
  "./src/contracts/agents/private.ts",
];

test("a subpath resolves through the most specific export key", () => {
  const resolve = (subpath) => resolveExportTarget({ exports: exportsMap, subpath });
  assert.equal(resolve("."), "./dist/index.js");
  assert.equal(resolve("./memory"), "./dist/memory/index.js");
  assert.equal(resolve("./contracts/events"), "./dist/contracts/events.js");
  assert.equal(resolve("./contracts/agents/private"), null);
  assert.equal(resolve("./data/a.json"), "./data/a.json");
});

test("pattern exports are expanded from the package's source files", () => {
  assert.deepEqual(listExportSubpaths({ exports: exportsMap, files }).sort(), [
    ".", "./contracts/events", "./contracts/view", "./memory",
  ]);
});

test("a map without subpath keys exports only the package root", () => {
  const exports = { import: "./dist/index.js" };
  assert.equal(resolveExportTarget({ exports, subpath: "." }), "./dist/index.js");
  assert.equal(resolveExportTarget({ exports, subpath: "./memory" }), null);
  assert.deepEqual(listExportSubpaths({ exports, files }), ["."]);
});
