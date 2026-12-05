import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("redirect edit parity journey does not import website source", () => {
  const journey = new URL("../../e2e/journeys/redirects-tool-invoke.journey.ts", import.meta.url);
  // A server import can crash Playwright before it registers any tests.
  assert.doesNotMatch(readFileSync(journey, "utf8"), /["'](?:\.\.\/)+apps\/website\/src\/|["']#src\//);
});
