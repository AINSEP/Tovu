import assert from "node:assert/strict";
import test from "node:test";
import { counted, nonZero, resetCounts, type Counts } from "./fixtures/frozen-db-harness.js";

test("counted preserves properties, receiver state and arguments without double-counting internal calls", () => {
  const inner = {
    value: 3,
    metadata: { label: "frozen host" },
    add({ delta }: { delta: number }, _optional = {}) { this.value += delta; return this.value; },
    twice({ delta }: { delta: number }, _optional = {}) { this.add({ delta }); return this.add({ delta }); },
  };
  const counts: Counts = {};
  const calls: { method: string; args: unknown[] }[] = [];
  const wrapped = counted(inner, counts, (method, args) => { calls.push({ method, args }); });

  assert.equal(wrapped.value, 3);
  assert.equal(wrapped.metadata, inner.metadata);
  assert.deepEqual(counts, {});
  assert.equal(wrapped.add({ delta: 4 }), 7);
  assert.equal(wrapped.twice({ delta: 2 }), 11);
  assert.equal(wrapped.add({ delta: -2 }), 9);
  assert.equal(inner.value, 9);
  assert.deepEqual(counts, { add: 2, twice: 1 });
  assert.deepEqual(calls, [
    { method: "add", args: [{ delta: 4 }] },
    { method: "twice", args: [{ delta: 2 }] },
    { method: "add", args: [{ delta: -2 }] },
  ]);
});

test("counted records failed calls without a recorder and preserves the original error", () => {
  const failure = new Error("fixture read refused");
  const counts: Counts = {};
  const wrapped = counted({ read(_required = {}, _optional = {}) { throw failure; } }, counts);

  assert.throws(() => wrapped.read({}), error => error === failure);
  assert.throws(() => wrapped.read({}), error => error === failure);
  assert.deepEqual(counts, { read: 2 });
});

test("nonZero returns only positive counts in method-name order without changing its input", () => {
  const counts = { zebra: 2, zero: 0, middle: 1, negative: -1, alpha: 3 };

  assert.deepEqual(Object.entries(nonZero(counts)), [["alpha", 3], ["middle", 1], ["zebra", 2]]);
  assert.deepEqual(counts, { zebra: 2, zero: 0, middle: 1, negative: -1, alpha: 3 });
  assert.deepEqual(nonZero({}), {});
});

test("resetCounts clears every supplied counter in place and counting restarts at one", () => {
  const first: Counts = { read: 7, open: 0 };
  const second: Counts = { seal: 4 };
  const empty: Counts = {};
  const wrapped = counted({ read(_required = {}, _optional = {}) { return "fresh read"; } }, first);

  resetCounts(first, second, empty);
  assert.deepEqual([first, second, empty], [{}, {}, {}]);
  assert.equal(wrapped.read({}), "fresh read");
  assert.deepEqual(first, { read: 1 });
  assert.deepEqual(second, {});
});
