import assert from "node:assert/strict";
import test from "node:test";

import { readStructuredLogRecord as readStructuredRecord } from "@jini-ai/observability/log-file";

const envelope = (extra: string) => `{"level":"info","event":"site.booted","message":"Booted","errorCode":null${extra}}`;

test("a logger envelope is promoted to fields and a readable message", () => {
  assert.deepEqual(readStructuredRecord({ message: envelope(',"meta":{"port":1}'), level: "info" }),
    { event: "site.booted", errorCode: null, message: 'Booted {"port":1}' }, "the envelope is promoted");
});

test("partial or unstringifiable JSON stays a plain console line", () => {
  assert.equal(readStructuredRecord({ message: '{"level":"info",', level: "info" }), undefined, "partial JSON is refused");
  const depth = 30_000;
  const nested = `${"[".repeat(depth)}${"]".repeat(depth)}`;
  assert.equal(readStructuredRecord({ message: envelope(`,"meta":${nested}`), level: "info" }), undefined, "overflow is refused, not thrown");
});
