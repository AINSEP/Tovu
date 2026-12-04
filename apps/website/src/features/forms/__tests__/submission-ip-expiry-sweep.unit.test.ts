import assert from "node:assert/strict";
import { test } from "node:test";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { ContentKernel } from "#src/platform/db/content-kernel";
import { startSubmissionIpExpirySweep } from "../submission-ip-expiry-sweep.js";

test("submission IP expiry reports one private incident and purges on the next tick", async t => {
  const records: Parameters<ErrorReporter["record"]>[0][] = [];
  const logs: unknown[] = [];
  const secret = "tovu_ak_test_secret_that_must_not_appear";
  const ip = "2001:db8::1234";
  const reporter = { record(input: Parameters<ErrorReporter["record"]>[0]) {
    records.push(input);
    return { errorId: "ERR-1111-2222-3333-4444" };
  } };
  let tick: () => void = () => assert.fail("missing timer");
  t.mock.method(globalThis, "setInterval", (run: () => void) => { tick = run; return { unref() {} }; });
  t.mock.method(globalThis, "clearInterval", () => {});
  t.mock.method(console, "warn", (...args: unknown[]) => logs.push(args));
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));

  let passes = 0;
  const stop = startSubmissionIpExpirySweep({
    kernel: { dialect: "sqlite" } as ContentKernel,
    sweep: async () => {
      if (++passes === 1) throw new Error(`could not purge ${ip}: ${secret}`);
      return 1;
    },
  }, { reporter });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(records.length, 1);
    const [record] = records;
    assert.equal(record?.operation, "forms.submission-ip-expiry");
    assert.ok(record?.error instanceof Error);
    assert.doesNotMatch(String(record.error.stack), /2001:db8|tovu_ak_/);
    assert.deepEqual(logs, []);
    tick();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(passes, 2);
    assert.equal(records.length, 1);
  } finally {
    await stop();
  }
});
