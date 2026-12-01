import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { Request, Response } from "express";
import { createByokToolSurface } from "#src/assistant/index";
import { createRouteDeps } from "../../app.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { handleTurn, type ByokTurnContext, type LiveByokToolRun } from "../assistant-byok-turn.js";

test("a lowered turn whose tracing port rejects ends with Stop and releases its run and close listener", { timeout: 5000 }, async () => {
  const liveToolRuns = new Map<string, LiveByokToolRun>();
  const base = createRouteDeps();
  const reporter = createRouteIncidentReporter().reporter;
  const failure = new Error("tracking interrupted during tool access withdrawal");
  let runAtFailure: LiveByokToolRun | undefined;
  const routeDeps = { ...base, tracker: { ...base.tracker, trace: async () => {
    assert.equal(liveToolRuns.size, 1);
    runAtFailure = [...liveToolRuns.values()][0]!;
    // This is the state the access-lowering owner establishes before waiting for turn cleanup.
    runAtFailure.lowered = true;
    runAtFailure.abort.abort();
    throw failure;
  } } };
  const chunks: string[] = [];
  const response = Object.assign(new EventEmitter(), {
    locals: { principal: { id: "owner-7" } }, writableEnded: false,
    status(code: number) { assert.equal(code, 200); return response; },
    set() { return response; },
    write(chunk: string) { chunks.push(chunk); return true; },
    end() { response.writableEnded = true; response.emit("close"); return response; },
  });
  const forgotten: unknown[] = [];
  const context: ByokTurnContext = {
    routeDeps, reporter, liveToolRuns,
    resolvedToolSurface: createByokToolSurface({ ...routeDeps, reporter }, { installExtensions: false }),
    credentialPort: { resolve: async () => ({ protocol: "anthropic", apiKey: "fixture-key", model: "fixture-model" }) } as ByokTurnContext["credentialPort"],
    automaticPluginRuns: { forget: (input: unknown) => { forgotten.push(input); } } as unknown as ByokTurnContext["automaticPluginRuns"],
  };
  await handleTurn({ req: { body: { messages: [{ role: "user", content: "Hello" }] }, httpVersionMajor: 1 } as Request,
    res: response as unknown as Response, context });
  assert.deepEqual(chunks, ['event: end\ndata: {"reason":"stop"}\n\n']);
  assert.equal(response.writableEnded, true);
  assert.equal(liveToolRuns.size, 0);
  assert.equal(response.listenerCount("close"), 0);
  assert.notEqual(runAtFailure, undefined);
  await runAtFailure!.done;
  response.emit("close");
  assert.deepEqual(forgotten, [{ runId: runAtFailure!.runId }]);
});
