import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { WorkerFactory } from "@jini-ai/sandbox/node-worker";
import { renderInWorkerSandbox } from "../worker-sandbox.js";
import type { SiteRenderContext } from "@jini-ai/cms/public-http/http/site/render-context";

test("Liquid and Handlebars visitors share a two-worker render limit and recover after cleanup", async (t) => {
  const workers: { events: EventEmitter; terminated: boolean }[] = [];
  const pending: Promise<unknown>[] = [];
  const workerFactory: WorkerFactory = { spawn: () => {
    const worker = { events: new EventEmitter(), terminated: false };
    workers.push(worker);
    return {
      once: (subscription) => {
        if (subscription.event === "message") worker.events.once("message", (message) => subscription.listener({ message }));
        else if (subscription.event === "error") worker.events.once("error", (error) => subscription.listener({ error }));
        else worker.events.once("exit", (code) => subscription.listener({ code }));
      },
      terminate: async () => { worker.terminated = true; return 0; },
    };
  } };
  const ctx: SiteRenderContext = {
    siteTitle: "Capacity fixture", route: "home", posts: [], products: [], themeName: null, widgetRegions: {},
    widgetInlineResolved: new Map(), mediaTransformVersions: new Map(), mediaAssetMetadata: new Map(), assignedTerms: [],
  };
  // The injected worker ignores entry paths. Fixture names bypass source compilation so this
  // checks the shared host policy without spawning Node workers or an esbuild subprocess.
  const render = ({ engine }: { engine: string }, _options = {}) => {
    const result = renderInWorkerSandbox({ workerBasename: `${engine}-capacity-fixture`, errorLabel: engine, input: {
      source: "hello", ctx,
    } }, { workerFactory, productRoot: process.cwd(), timeoutMs: 60_000 });
    pending.push(result);
    return result;
  };
  const first = render({ engine: "Liquid" });
  const second = render({ engine: "Handlebars" });
  const refused = render({ engine: "Liquid" });
  const refusal = assert.rejects(refused, { name: "WorkerCapacityError" });
  try {
    assert.equal(workers.length, 2);
    await refusal;
    workers[0]!.events.emit("message", { ok: true, html: "first" });
    assert.equal(await first, "first");
    assert.equal(workers[0]!.terminated, true);
    const third = render({ engine: "Handlebars" });
    assert.equal(workers.length, 3);
    workers[1]!.events.emit("message", { ok: true, html: "second" });
    workers[2]!.events.emit("message", { ok: true, html: "third" });
    assert.deepEqual(await Promise.all([second, third]), ["second", "third"]);

    await t.test("a worker error preserves its cause and frees only its own shared slot", async () => {
      const offset = workers.length;
      const failed = render({ engine: "Liquid" });
      const survivor = render({ engine: "Handlebars" });
      const cause = new Error("Liquid worker crashed");
      const rejection = assert.rejects(failed, error => {
        assert.equal(error, cause);
        return true;
      });
      pending.push(rejection);
      workers[offset]!.events.emit("error", cause);
      await rejection;
      assert.equal(workers[offset]!.terminated, true);
      assert.equal(workers[offset + 1]!.terminated, false);

      const replacement = render({ engine: "Liquid" });
      // Node emits exit after error; that second terminal event must not free another slot.
      workers[offset]!.events.emit("exit", 1);
      const overflowRejection = assert.rejects(render({ engine: "Handlebars" }), { name: "WorkerCapacityError" });
      pending.push(overflowRejection);
      assert.equal(workers.length, offset + 3, "a refused render must not spawn a worker");
      await overflowRejection;
      workers[offset + 1]!.events.emit("message", { ok: true, html: "surviving Handlebars" });
      workers[offset + 2]!.events.emit("message", { ok: true, html: "replacement Liquid" });
      assert.deepEqual(await Promise.all([survivor, replacement]), ["surviving Handlebars", "replacement Liquid"]);
    });

    await t.test("a silent worker exit rejects with its engine and code and restores shared capacity", async () => {
      const offset = workers.length;
      const exited = render({ engine: "Handlebars" });
      const survivor = render({ engine: "Liquid" });
      const rejection = assert.rejects(exited, { message: "Handlebars render worker exited with code 7" });
      pending.push(rejection);
      workers[offset]!.events.emit("exit", 7);
      await rejection;
      assert.equal(workers[offset]!.terminated, true);
      assert.equal(workers[offset + 1]!.terminated, false);

      const replacement = render({ engine: "Handlebars" });
      const overflowRejection = assert.rejects(render({ engine: "Liquid" }), { name: "WorkerCapacityError" });
      pending.push(overflowRejection);
      assert.equal(workers.length, offset + 3, "exit and termination must release the same lease only once");
      await overflowRejection;
      workers[offset + 1]!.events.emit("message", { ok: true, html: "surviving Liquid" });
      workers[offset + 2]!.events.emit("message", { ok: true, html: "replacement Handlebars" });
      assert.deepEqual(await Promise.all([survivor, replacement]), ["surviving Liquid", "replacement Handlebars"]);
    });
  } finally {
    for (const worker of workers) worker.events.emit("message", { ok: true, html: "cleanup" });
    await Promise.allSettled([...pending, refusal]);
  }
});
