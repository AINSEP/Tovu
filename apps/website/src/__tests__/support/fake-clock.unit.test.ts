import assert from "node:assert/strict";
import test from "node:test";

import { createFakeClock } from "./fake-clock.js";

test("fake clock exposes the initial instant while preserving the caller's ISO spelling", () => {
  const clock = createFakeClock({ startIso: "2000-01-01T01:00:00+01:00" });
  assert.equal(clock.nowMs(), 946684800000);
  assert.equal(clock.nowIso(), "2000-01-01T01:00:00+01:00");
});

test("setting a fake clock updates both readers without changing another instance", () => {
  const clock = createFakeClock({ startIso: "2000-01-01T00:00:00Z" });
  const other = createFakeClock({ startIso: "2000-01-01T00:00:00Z" });
  clock.set("2000-01-02T01:00:00+01:00");
  assert.equal(clock.nowMs(), 946771200000);
  assert.equal(clock.nowIso(), "2000-01-02T01:00:00+01:00");
  assert.equal(other.nowMs(), 946684800000);
  assert.equal(other.nowIso(), "2000-01-01T00:00:00Z");
});

test("advancing a fake clock accumulates signed milliseconds and normalizes the ISO reader", () => {
  const clock = createFakeClock({ startIso: "2000-01-01T01:00:00+01:00" });
  clock.advanceMs(1250);
  assert.equal(clock.nowMs(), 946684801250);
  assert.equal(clock.nowIso(), "2000-01-01T00:00:01.250Z");
  clock.advanceMs(-1500);
  assert.equal(clock.nowMs(), 946684799750);
  assert.equal(clock.nowIso(), "1999-12-31T23:59:59.750Z");
  clock.advanceMs(0);
  assert.equal(clock.nowMs(), 946684799750);
  assert.equal(clock.nowIso(), "1999-12-31T23:59:59.750Z");
});

test("an unparseable initial timestamp fails with the fixture's RangeError diagnosis", () => {
  assert.throws(() => createFakeClock({ startIso: "not-a-timestamp" }), {
    name: "RangeError", message: "fake-clock: 'not-a-timestamp' is not a parseable timestamp",
  });
});

test("a rejected set leaves both clock readers intact and permits a later valid set", () => {
  const clock = createFakeClock({ startIso: "2000-01-01T00:00:00Z" });
  assert.throws(() => clock.set("bad-time"), {
    name: "RangeError", message: "fake-clock: 'bad-time' is not a parseable timestamp",
  });
  assert.equal(clock.nowMs(), 946684800000);
  assert.equal(clock.nowIso(), "2000-01-01T00:00:00Z");
  clock.set("2000-01-02T00:00:00Z");
  assert.equal(clock.nowMs(), 946771200000);
  assert.equal(clock.nowIso(), "2000-01-02T00:00:00Z");
});
