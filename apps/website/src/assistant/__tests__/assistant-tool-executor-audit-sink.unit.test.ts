import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import assert from "node:assert/strict";
import test from "node:test";
import { createToolRegistry } from "@jini-ai/core";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";

import { createAssistantToolExecutor } from "../tool-recovery-preset.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

/** The assistant executor's attempt audit is observation, not a gate: a sink that throws is
 *  reported on stderr with a redacted cause and the tool call still completes. */
test("a throwing attempt-audit sink is reported on stderr and never breaks the call", async (t) => {
  const registry = createToolRegistry({});
  let calls = 0;
  registry.register({ descriptor: { id: "probe_read", description: "probe", inputSchema: { type: "object" } },
    policy: { authorize: () => "allow" }, handler: async () => { calls++; return { ok: true }; } });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const appended: unknown[] = [];
  const cause = new Error("disk full password=hunter2hunter2 tovu_ak_123456789abc.abcdefghijklmnopqrstuv");
  const executor = createAssistantToolExecutor({ reporter: testToolReporter(), registry, surfaceExchanges,
    toolAttemptAudit: { workspaceId: "ws", sink: { append: async (row) => { appended.push(row); throw cause; } } } });
  const logged: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { logged.push(args); });

  const result = await executor.execute({ toolId: "probe_read", principal: { id: "owner" }, run: { id: "run" }, input: {} });
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.restoreAll();

  assert.equal(result.status, "completed");
  assert.equal(calls, 1);
  assert.ok(appended.length >= 1, "the attempt was offered to the sink");
  assert.ok(logged.length >= 1);
  for (const args of logged) assert.deepEqual(args, ["[tool-audit] sink threw; execution is unaffected", formatErrorForLog({ error: cause }, TOVU_ERROR_REDACTION_OPTIONS)]);
  assert.match(JSON.stringify(logged), /disk full/);
  assert.doesNotMatch(JSON.stringify(logged), /hunter2hunter2|abcdefghijklmnopqrstuv/);
});
