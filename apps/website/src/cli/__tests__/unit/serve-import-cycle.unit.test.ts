import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Architecture tools include type imports: the listener must not point back into its caller.
test("the serve listener has no import back into the serve command", () => {
  const source = readFileSync(new URL("../../commands/serve-listen.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bfrom\s+["']\.\/serve\.(?:js|ts)["']/);
});
