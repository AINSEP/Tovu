import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

/**
 * @file The two theme worker entry scripts, run as real `worker_threads` Workers straight from
 * source (tsx ESM loader, no precompiled bundle): each posts exactly one reply — its engine's
 * render result for the given `workerData` — and exits. Malformed input is used so the reply is
 * the entry's own controlled refusal, independent of any theme fixture.
 */

async function runEntry(file: string, workerData: unknown): Promise<{ messages: unknown[]; exitCode: number }> {
  const worker = new Worker(new URL(file, import.meta.url), { workerData, execArgv: ["--import", "tsx"] });
  const messages: unknown[] = [];
  worker.on("message", (message) => messages.push(message));
  const exitCode = await new Promise<number>((resolve, reject) => { worker.once("exit", resolve); worker.once("error", reject); });
  return { messages, exitCode };
}

test("the Liquid worker entry posts one controlled reply for malformed workerData and exits cleanly", async () => {
  assert.deepEqual(await runEntry("../liquid-worker.ts", null), {
    messages: [{ ok: false, error: "liquid-worker received malformed workerData" }], exitCode: 0,
  });
});

test("the Handlebars worker entry posts one controlled reply for malformed workerData and exits cleanly", async () => {
  assert.deepEqual(await runEntry("../handlebars-worker.ts", { source: 42 }), {
    messages: [{ ok: false, error: "handlebars-worker received malformed workerData" }], exitCode: 0,
  });
});

test("the Handlebars worker removes both real template require hooks while preserving the JSON loader", { timeout: 30_000 }, async t => {
  // Use the source sandbox's CJS bootstrap so the entry's .js imports resolve to TypeScript.
  // All globals and loader changes belong to this disposable worker, never the test process.
  const script = `
    const assert = require("node:assert/strict");
    const { parentPort } = require("node:worker_threads");
    require("handlebars");
    const extensions = require.extensions;
    const jsonLoader = extensions[".json"];
    assert.equal(typeof extensions[".hbs"], "function");
    assert.equal(typeof extensions[".handlebars"], "function");
    assert.equal(typeof jsonLoader, "function");
    require("tsx/cjs/api").register();
    require(${JSON.stringify(fileURLToPath(new URL("../handlebars-worker.ts", import.meta.url)))});
    parentPort.postMessage({
      hbs: Object.hasOwn(extensions, ".hbs"),
      handlebars: Object.hasOwn(extensions, ".handlebars"),
      jsonLoaderPreserved: extensions[".json"] === jsonLoader,
    });
  `;
  const worker = new Worker(script, { eval: true, workerData: { source: 42 }, execArgv: [] });
  t.after(async () => { await worker.terminate(); });
  const messages: unknown[] = [];
  worker.on("message", message => { messages.push(message); });
  const exitCode = await new Promise<number>((resolve, reject) => {
    worker.once("exit", resolve);
    worker.once("error", reject);
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(messages, [
    { ok: false, error: "handlebars-worker received malformed workerData" },
    { hbs: false, handlebars: false, jsonLoaderPreserved: true },
  ]);
});
