import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";

import { listServerTestFiles } from "../list-server-test-files.js";
import { isIntegrationTestFile } from "../route-coverage-lib.js";
import { isolatedScript } from "./helpers/isolated-script.js";

test("list-server CLI rejects missing and unsupported tiers before enumerating files", (t) => {
  const f = isolatedScript({ t, script: "list-server-test-files.ts" });
  for (const args of [[], ["all"], ["UNIT"]]) {
    const result = f.run({ args });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim(), "Usage: npx tsx development/scripts/list-server-test-files.ts <unit|integration>");
  }
});

test("list-server CLI prints only the requested tier and handles an empty tier", (t) => {
  const f = isolatedScript({ t, script: "list-server-test-files.ts" });
  for (const file of ["value.test.ts", "value.integration.test.ts", "__tests__/integration/route.test.ts", "ignored.spec.ts"]) {
    f.write({ file: `apps/website/src/server/${file}`, text: "" });
  }
  const unit = f.run({ args: ["unit"] });
  assert.equal(unit.status, 0, unit.stderr);
  assert.equal(unit.stdout, "apps/website/src/server/value.test.ts\n");
  const integration = f.run({ args: ["integration"] });
  assert.equal(integration.status, 0, integration.stderr);
  assert.deepEqual(integration.stdout.trim().split("\n").sort(), [
    "apps/website/src/server/__tests__/integration/route.test.ts",
    "apps/website/src/server/value.integration.test.ts",
  ]);
  fs.rmSync(path.join(f.root, "apps/website/src/server"), { recursive: true });
  f.write({ file: "apps/website/src/server/ignored.spec.ts", text: "" });
  const empty = f.run({ args: ["unit"] });
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout, "");
});

/**
 * @file Sanity coverage for `listServerTestFiles` — the shared enumeration behind
 * `test:cov:server:unit` / `test:cov:server:integration` (package.json). Real filesystem/`find`
 * shell-out against this actual repo checkout, deliberately: the thing worth verifying is that the
 * two lists partition the real `apps/website/src/server/**\/*.test.ts` set with no overlap and no
 * gaps, using the SAME classifier the route-coverage diff gate's tier split depends on.
 */

test("listServerTestFiles: unit and integration lists partition all src/server test files with zero overlap", () => {
  const unit = listServerTestFiles("unit");
  const integration = listServerTestFiles("integration");

  assert.ok(unit.length > 0, "expected at least one unit test file in src/server");
  assert.ok(integration.length > 0, "expected at least one integration test file in src/server");

  const overlap = unit.filter((f) => integration.includes(f));
  assert.deepEqual(overlap, []);

  const repo = path.resolve(import.meta.dirname, "../../..");
  function enumerate(directory: string): string[] {
    return fs.readdirSync(path.join(repo, directory), { withFileTypes: true }).flatMap((entry) => {
      const file = `${directory}/${entry.name}`;
      return entry.isDirectory() ? enumerate(file) : entry.isFile() && entry.name.endsWith(".test.ts") ? [file] : [];
    });
  }
  assert.deepEqual([...unit, ...integration].sort(), enumerate("apps/website/src/server").sort(), "partition must include every server test exactly once");

  for (const f of unit) assert.equal(isIntegrationTestFile(f), false, `${f} should not classify as integration`);
  for (const f of integration) assert.equal(isIntegrationTestFile(f), true, `${f} should classify as integration`);
});

test("listServerTestFiles: known integration suites are present in the integration list", () => {
  const integration = listServerTestFiles("integration");
  assert.ok(
    integration.includes("apps/website/src/server/__tests__/integration/boot-lifecycle-real-deps.integration.test.ts")
  );
});
