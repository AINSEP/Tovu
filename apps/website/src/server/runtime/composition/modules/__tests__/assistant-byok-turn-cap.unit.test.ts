import assert from "node:assert/strict";
import test from "node:test";

import { byokProviderTurnOptions } from "../assistant-byok-turn.js";

/** @file Owner 12-09: a BYOK run may take up to 100 tool turns before it stops (owner order #4). */

test("a BYOK turn passes the owner's 100-turn cap to the provider adapter", () => {
  const [, options] = byokProviderTurnOptions({
    credential: { protocol: "anthropic", apiKey: "test", model: "test" } as Parameters<typeof byokProviderTurnOptions>[0]["credential"],
    system: "test", messages: [], toolSurface: { providerTools: [] }, executeTool: async () => ({ content: "" }),
    abort: new AbortController(), onEvent: () => {},
  });
  assert.equal(options.maxToolTurns, 100);
});
