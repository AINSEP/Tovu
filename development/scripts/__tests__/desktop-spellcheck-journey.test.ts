import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the macOS spelling journey waits on the native menu without an unsupported Session API", () => {
  const journey = readFileSync(new URL("../../e2e/desktop-shell.spec.ts", import.meta.url), "utf8");
  assert.doesNotMatch(journey, /isWordMisspelled/);
  assert.match(journey, /await expect\.poll\(async \(\) => \{[\s\S]*?sendInputEvent\([\s\S]*?offersThe: true/);
  assert.match(journey, /toBe\("the "\)/);
});
