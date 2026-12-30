import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import test from "node:test";
import * as processes from "@jini-ai/platform/process";
import type { AdminCommandSurface } from "#src/assistant/index";

const stubbornHelper = `
  const { spawn } = require("node:child_process");
  process.once("message", () => {
    const native = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    process.on("SIGTERM", () => {
      native.once("exit", () => process.exit(0));
      native.kill();
    });
    process.send({ fixtureChildPid: native.pid });
    process.on("message", () => {});
    setInterval(() => {}, 1000);
  });
`;

test("Stop during startup ends a helper that ignores the request and reaps its child", async t => {
  let launched!: processes.LaunchedChild;
  let ready!: Promise<[{ fixtureChildPid: number }]>;
  t.mock.module("@jini-ai/platform/process", { namedExports: { ...processes,
    launchChild(spec: processes.ChildSpec, options: processes.LaunchOptions) {
      launched = processes.launchChild({ ...spec, args: ["-e", stubbornHelper] }, options);
      ready = once(launched.child, "message") as typeof ready;
      t.after(async () => { await launched.stop(); await launched.exited; });
      return launched;
    },
  } });
  const { createOpenCodeByokExecutor } = await import("../assistant-opencode.js");
  const execute = createOpenCodeByokExecutor({ surfaceExchanges: {} as AdminCommandSurface["surfaceExchanges"] });
  const abort = new AbortController();
  const result = execute({
    credential: { protocol: "openai", apiKey: randomUUID(), model: "fixture", baseUrl: "http://127.0.0.1:1/v1" },
    toolSurface: { providerTools: [] }, executeTool: async () => ({ content: "" }),
    abort, run: { id: randomUUID() }, principal: { id: "fixture" },
    system: "Fixture system prompt.", messages: [{ role: "user", content: "Hold during startup." }], onEvent() {}, onFailure() {},
  });
  const deadline = AbortSignal.timeout(16_000);
  while (!ready) await delay(10, undefined, { signal: deadline });
  const [{ fixtureChildPid }] = await ready;
  const helperPid = launched.pid;
  abort.abort();
  const settled = await Promise.race([result, once(deadline, "abort").then(() => null)]);
  assert.equal(settled?.stopReason, "cancelled", "the turn terminates even with a stuck worker");
  const remaining = await processes.listProcessSnapshots();
  assert.ok(remaining.every(({ pid }) => pid !== helperPid && pid !== fixtureChildPid), "the helper and its child are gone");
});
