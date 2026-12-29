import assert from "node:assert/strict";
import test from "node:test";
import { startPeriodicWork } from "./periodic-work.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("periodic work waits for a slow pass before scheduling the next one", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const first = deferred();
  const work = startPeriodicWork({ ms: 10, run: () => {
    calls += 1;
    return first.promise;
  } });
  t.after(() => work.cancel());

  t.mock.timers.tick(10);
  assert.equal(calls, 1);
  t.mock.timers.tick(100);
  assert.equal(calls, 1);
  first.resolve();
  await first.promise;
  t.mock.timers.tick(10);
  assert.equal(calls, 2);
});

test("cancelling during a pass prevents the next timer", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const pass = deferred();
  const work = startPeriodicWork({ ms: 10, run: () => {
    calls += 1;
    return pass.promise;
  } });
  t.mock.timers.tick(10);
  assert.equal(calls, 1);
  work.cancel();
  pass.resolve();
  await pass.promise;
  t.mock.timers.tick(100);
  assert.equal(calls, 1);
});
