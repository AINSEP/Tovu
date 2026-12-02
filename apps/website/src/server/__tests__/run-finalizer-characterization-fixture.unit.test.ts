import assert from "node:assert/strict";
import test from "node:test";

import { liveStream, until } from "./run-finalizer-characterization.fixture.js";

// These helpers are shared by the finalizer race suites. A premature polling success or an
// inaccurate stream lifecycle can conceal a finalizer regression or break its cleanup.
test("until waits for a condition that becomes true on a later event-loop turn", async () => {
  let ready = false;
  const changed = new Promise<void>((resolve) => {
    setImmediate(() => { ready = true; resolve(); });
  });
  await until(() => ready, "the checkpoint completes");
  assert.equal(ready, true, "polling must not report success before the checkpoint");
  await changed;
});

test("until rejects with the missing condition's label when its polling budget is exhausted", async () => {
  await assert.rejects(until(() => false, "the checkpoint completes"), {
    name: "Error",
    message: "never happened: the checkpoint completes",
  });
});

test("liveStream preserves queued frames and repeated close leaves the reader at EOF", async () => {
  const stream = liveStream();
  const reader = stream.response.body!.getReader();
  try {
    stream.push("first frame\n", "second frame\n");
    stream.close();
    stream.close();
    const first = await reader.read();
    assert.equal(first.done, false);
    assert.equal(new TextDecoder().decode(first.value), "first frame\nsecond frame\n");
    assert.deepEqual(await reader.read(), { done: true, value: undefined });
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
});

test("liveStream cancellation ends a pending read and a later daemon close stays at EOF", async () => {
  const stream = liveStream();
  const reader = stream.response.body!.getReader();
  try {
    const pending = reader.read();
    await reader.cancel("visitor disconnected");
    stream.close();
    stream.close();
    assert.deepEqual(await pending, { done: true, value: undefined });
    assert.deepEqual(await reader.read(), { done: true, value: undefined });
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
});
