import assert from "node:assert/strict";
import { AssertionError } from "node:assert";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, vi } from "../fixtures/vitest-compat.js";

/**
 * @file `../fixtures/vitest-compat.ts` must FAIL a wrong assertion, or every ported deploy-target case
 * running on it would be a green that proves nothing.
 */

test("the vitest compat matchers fail wrong assertions and pass right ones", async () => {
  assert.throws(() => expect(1).toBe(2), { constructor: AssertionError, name: "AssertionError", message: "expected 1 to be 2" });
  assert.throws(() => expect({ a: 1 }).toEqual({ a: 1, b: 2 }));
  assert.throws(() => expect({ a: 1, b: 2 }).toEqual({ a: 1 }));
  expect({ a: 1, b: 2 }).toMatchObject({ a: 1 });
  assert.throws(() => expect({ a: 1 }).toMatchObject({ a: 2 }), { constructor: AssertionError, name: "AssertionError", message: 'expected {"a":1} to match {"a":2}' });
  assert.throws(() => expect("abc").toMatch(/z/), { constructor: AssertionError, name: "AssertionError", message: 'expected "abc" to match /z/' });
  assert.throws(() => expect(vi.fn()).toHaveBeenCalled(), { constructor: AssertionError, name: "AssertionError", message: "expected the mock to have been called" });
  assert.throws(() => expect("x").not.toBe("x"), { constructor: AssertionError, name: "AssertionError", message: 'NOT: expected "x" to be "x"' });
  await assert.rejects(expect(Promise.resolve(1)).rejects.toThrow("x"));
  await assert.rejects(expect(Promise.reject(new Error("abc"))).rejects.toThrow("zzz"));
  await expect(Promise.reject(new Error("abc"))).rejects.toThrow("ab");
  assert.throws(() => (expect("s") as unknown as Record<string, () => void>).toFoo!(), /unsupported matcher 'toFoo'/);
  expect({ m: "hello world" }).toMatchObject({ m: expect.stringContaining("world") });
  assert.throws(() => expect({ m: "hello" }).toMatchObject({ m: expect.stringContaining("world") }), { constructor: AssertionError, name: "AssertionError", message: 'expected {"m":"hello"} to match {"m":{"description":"StringContaining \\"world\\""}}' });
});

test("compat mocks retain exact arguments, resolve configured values and clear calls", async () => {
  const fn = vi.fn().mockResolvedValue("resolved");
  assert.equal(await fn("first", { id: 2 }), "resolved");
  assert.equal(await fn("second"), "resolved");
  assert.deepEqual(fn.mock.calls, [["first", { id: 2 }], ["second"]]);
  expect(fn).toHaveBeenCalledTimes(2);
  assert.throws(() => expect(fn).toHaveBeenCalledTimes(1), { constructor: AssertionError, name: "AssertionError", message: "expected 2 calls to be 1" });
  fn.mockClear();
  assert.deepEqual(fn.mock.calls, []);
  assert.equal(await fn("third"), "resolved");
  assert.deepEqual(fn.mock.calls, [["third"]]);
});

test("compat timers fire at the deadline and globals restore to their original value", async () => {
  const original = globalThis.fetch;
  const replacement = async () => new Response("stubbed");
  vi.useFakeTimers();
  try {
    const fired: string[] = [];
    setTimeout(() => fired.push("deadline"), 100);
    await vi.advanceTimersByTimeAsync(99);
    assert.deepEqual(fired, []);
    await vi.advanceTimersByTimeAsync(1);
    assert.deepEqual(fired, ["deadline"]);
    vi.stubGlobal("fetch", replacement);
    vi.stubGlobal("fetch", async () => new Response("second stub"));
    vi.unstubAllGlobals();
    assert.equal(globalThis.fetch, original);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    globalThis.fetch = original;
  }
});

for (const brokenCleanup of [false, true]) test(`caught forbidden fetch still fails after every cleanup; broken cleanup=${brokenCleanup}`, () => {
  const compatUrl = new URL("../fixtures/vitest-compat.ts", import.meta.url).href;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const root = mkdtempSync(path.join(tmpdir(), "tovu-network-guard-"));
  const childPath = path.join(root, "guard.test.mjs");
  try {
    writeFileSync(childPath, `
      import { after, afterEach, test } from 'node:test';
      import { writeFileSync } from 'node:fs';
      import { installNetworkGuard } from ${JSON.stringify(compatUrl)};
      import { onTeardown } from ${JSON.stringify(new URL("../../../../__tests__/fixtures/teardown.ts", import.meta.url).href)};
      installNetworkGuard();
      afterEach(t => writeFileSync(${JSON.stringify(path.join(root, "later-after-each"))} + t.name, "yes"));
      after(() => writeFileSync(${JSON.stringify(path.join(root, "cleaned"))}, "yes"));
      test('caught forbidden fetch', async t => {
        onTeardown({ t, step: () => writeFileSync(${JSON.stringify(path.join(root, "queued-cleanup"))}, "yes") });
        onTeardown({ t, step: () => { if (${brokenCleanup}) { writeFileSync(${JSON.stringify(path.join(root, "broken-cleanup-attempted"))}, "yes"); throw new Error('cleanup canary'); } } });
        await globalThis.fetch('https://guard.example.test/forbidden').catch(() => {});
        await globalThis.fetch(new URL('https://guard.example.test/url-input')).catch(() => {});
        await globalThis.fetch(new Request('https://guard.example.test/request-input')).catch(() => {});
      });
      test('clean following test', () => {});
    `);
    // These assertions inspect TAP; Node's default reporter can be spec instead.
    const run = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-reporter=tap", "--test-timeout=60000", "--test-concurrency=2", childPath], { encoding: "utf8", timeout: 60_000, env });
    assert.ifError(run.error);
    assert.equal(run.status, 1);
    if (brokenCleanup) {
      assert.match(run.stdout + run.stderr, /test teardown failed/);
      assert.equal(existsSync(path.join(root, "broken-cleanup-attempted")), true);
    } else {
      assert.match(run.stdout + run.stderr, /no test may reach the real network/);
      assert.match(run.stdout + run.stderr, /https:\/\/guard.example.test\/forbidden/);
      assert.match(run.stdout + run.stderr, /https:\/\/guard.example.test\/url-input/);
      assert.match(run.stdout + run.stderr, /https:\/\/guard.example.test\/request-input/);
    }
    // A guard failure must not skip the file's own cleanup (e.g. dialect-matrix's shared PGlite close).
    assert.equal(existsSync(path.join(root, "cleaned")), true, "file-level after hook must still run");
    assert.equal(existsSync(path.join(root, "later-after-eachcaught forbidden fetch")), true, "later afterEach must run before guard verification");
    assert.equal(existsSync(path.join(root, "later-after-eachclean following test")), true);
    assert.equal(existsSync(path.join(root, "queued-cleanup")), true, "queued cleanup must survive another cleanup failure");
    assert.match(run.stdout, /ok 2 - clean following test/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("compat value and error matchers accept the right value and reject the wrong one", () => {
  const cases: Array<[unknown, string, unknown[], unknown, string]> = [
    [new TypeError("bad"), "toBeInstanceOf", [TypeError], new Error("bad"), "expected {} to be an instance of TypeError"],
    [undefined, "toBeUndefined", [], null, "expected null to be undefined"],
    [null, "toBeNull", [], undefined, "expected undefined to be null"],
    ["present", "toBeDefined", [], undefined, "expected a defined value"],
    [["a", "b"], "toHaveLength", [2], ["a"], "expected length 1 to be 2"],
    [["a", "b"], "toContain", ["b"], ["a"], 'expected ["a"] to contain "b"'],
    [3, "toBeGreaterThan", [2], 2, "expected 2 to be greater than 2"],
    [{ key: "value" }, "toHaveProperty", ["key", "value"], { key: "wrong" }, 'expected {"key":"wrong"} to have property key'],
    [() => { throw new TypeError("bad"); }, "toThrow", [TypeError], () => { throw new Error("bad"); }, `expected thrown "bad" to match ${String(TypeError)}`],
  ];
  for (const [right, matcher, args, wrong, message] of cases) {
    expect(right)[matcher]!(...args);
    assert.throws(() => expect(wrong)[matcher]!(...args), { constructor: AssertionError, name: "AssertionError", message });
  }
});

test("compat equality distinguishes arrays, records, null and class values while ignoring undefined keys", () => {
  expect({ key: 2, omitted: undefined }).toEqual({ key: 2 });
  expect(Object.assign(Object.create(null), { key: 2 })).toEqual({ key: 2 });
  expect([1, { key: "value" }]).toEqual([1, { key: "value" }]);
  expect(new Date("2026-01-01")).toEqual(new Date("2026-01-01"));
  const cases: Array<{ actual: unknown; expected: unknown; message: string }> = [
    { actual: null, expected: {}, message: "expected null to equal {}" },
    { actual: 2, expected: {}, message: "expected 2 to equal {}" },
    { actual: [], expected: {}, message: "expected [] to equal {}" },
    { actual: {}, expected: [], message: "expected {} to equal []" },
    { actual: [1], expected: [1, 2], message: "expected [1] to equal [1,2]" },
    { actual: [2, 1], expected: [1, 2], message: "expected [2,1] to equal [1,2]" },
    { actual: { key: 2 }, expected: { key: 3 }, message: 'expected {"key":2} to equal {"key":3}' },
    { actual: 7, expected: expect.stringContaining("7"), message: 'expected 7 to equal {"description":"StringContaining \\"7\\""}' },
  ];
  for (const { actual, expected, message } of cases) {
    assert.throws(() => expect(actual).toEqual(expected), { name: "AssertionError", message });
  }
  expect(new Date("2026-01-01")).not.toEqual(new Date("2026-01-02"));
});

test("compat property and containment matchers refuse wrong types, inherited keys and wrong values", () => {
  expect({ key: undefined }).toHaveProperty("key");
  expect({ key: 3 }).toHaveProperty("key", 3);
  expect("prefix-value").toMatch("value");
  expect("prefix-value").toContain("value");
  const cases: Array<{ actual: unknown; matcher: string; args: unknown[]; message: string }> = [
    { actual: null, matcher: "toHaveProperty", args: ["key"], message: "expected null to have property key" },
    { actual: 1, matcher: "toHaveProperty", args: ["key"], message: "expected 1 to have property key" },
    { actual: {}, matcher: "toHaveProperty", args: ["toString"], message: "expected {} to have property toString" },
    { actual: {}, matcher: "toHaveProperty", args: ["key", 3], message: "expected {} to have property key" },
    { actual: 1, matcher: "toMatch", args: ["1"], message: "expected 1 to match 1" },
    { actual: null, matcher: "toContain", args: ["x"], message: 'expected null to contain "x"' },
    { actual: "abc", matcher: "toContain", args: ["z"], message: 'expected "abc" to contain "z"' },
    { actual: null, matcher: "toHaveLength", args: [1], message: "expected length undefined to be 1" },
  ];
  for (const { actual, matcher, args, message } of cases) {
    assert.throws(() => expect(actual)[matcher]!(...args), { name: "AssertionError", message });
  }
});

test("compat toThrow accepts string, regex, class and partial-object error contracts and rejects normal returns", () => {
  expect(() => { throw new Error("anything"); }).toThrow();
  expect(() => { throw new Error("bad input"); }).toThrow("input");
  expect(() => { throw new TypeError("bad input"); }).toThrow(TypeError);
  expect(() => { throw "plain failure"; }).toThrow(/plain failure/);
  expect(() => { throw Object.assign(new TypeError("bad input"), { code: "INVALID" }); }).toThrow({ message: "bad input", code: "INVALID" });
  assert.throws(() => expect(() => "returned").toThrow("failure"), { name: "AssertionError", message: "expected the function to throw" });
  assert.throws(() => expect(42).toThrow("failure"), { name: "AssertionError", message: "toThrow needs a function (or .rejects)" });
  assert.throws(() => expect(() => { throw "wrong"; }).toThrow(/wanted/), { name: "AssertionError", message: 'expected thrown "wrong" to match /wanted/' });
  assert.throws(() => expect(() => { throw { code: "WRONG" }; }).toThrow({ code: "INVALID" }), {
    name: "AssertionError", message: 'expected thrown {"code":"WRONG"} to match [object Object]',
  });
});

test("compat rejects applies value matchers to rejection reasons and refuses unsupported matchers or resolutions", async () => {
  await expect(Promise.reject({ code: "DENIED", extra: 2 })).rejects.toMatchObject({ code: "DENIED" });
  await expect(Promise.reject("plain failure")).rejects.toThrow(/plain failure/);
  await assert.rejects(expect(Promise.reject({ code: "WRONG" })).rejects.toMatchObject({ code: "DENIED" }), {
    name: "AssertionError", message: 'expected {"code":"WRONG"} to match {"code":"DENIED"}',
  });
  await assert.rejects(expect(Promise.resolve("failure")).rejects.toThrow("failure"), { name: "AssertionError", message: "expected a rejection, got a resolution" });
  await assert.rejects(expect(Promise.reject("reason")).rejects.toUnsupported!(), { name: "TypeError", message: "vitest-compat: unsupported matcher 'toUnsupported'" });
});

test("compat assertion messages retain labels and printable values when serialization fails", () => {
  assert.throws(() => expect(1, "invoice total").toBe(2), { name: "AssertionError", message: "invoice total: expected 1 to be 2" });
  assert.throws(() => expect(1, "invoice total").not.toBe(1), { name: "AssertionError", message: "NOT: invoice total: expected 1 to be 1" });
  const circular: { self?: unknown } = {};
  circular.self = circular;
  assert.throws(() => expect(circular).toBe(null), { name: "AssertionError", message: "expected [object Object] to be null" });
  assert.throws(() => expect(1n).toBe(2n), { name: "AssertionError", message: "expected 1 to be 2" });
});

test("compat mocks execute their implementation, record throwing calls and keep call history per instance", () => {
  const plain = vi.fn();
  assert.equal(plain("no implementation"), undefined);
  assert.deepEqual(plain.mock.calls, [["no implementation"]]);
  const fn = vi.fn(({ value }: { value: number }) => value * 3);
  assert.equal(fn({ value: 7 }), 21);
  assert.equal(fn({ value: 2 }), 6);
  assert.deepEqual(fn.mock.calls, [[{ value: 7 }], [{ value: 2 }]]);
  const failure = new Error("implementation refused");
  const throwing = vi.fn(() => { throw failure; });
  assert.throws(() => throwing("retained"), error => { assert.equal(error, failure); return true; });
  assert.deepEqual(throwing.mock.calls, [["retained"]]);
  assert.deepEqual(plain.mock.calls, [["no implementation"]]);
  assert.throws(() => expect(() => {}).toHaveBeenCalled(), { name: "AssertionError", message: "expected a vi.fn() mock" });
});
