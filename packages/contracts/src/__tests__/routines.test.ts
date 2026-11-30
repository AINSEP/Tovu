import assert from "node:assert/strict";
import test from "node:test";

import { isRoutineReconcileMessage, parseRoutineBeacon, parseRoutineRunMarker, ROUTINE_BEACON_MAX_BYTES, ROUTINES_RELEASE_ENABLED, routineUserTurnId } from "../routines.js";

test("the routine rollout remains opt-in", () => {
  assert.equal(ROUTINES_RELEASE_ENABLED, false);
});

test("wake reconciliation accepts only the exact private IPC message", () => {
  const wake = { type: "routines.reconcile", reason: "wake" };
  assert.equal(isRoutineReconcileMessage({ value: wake }), true);
  for (const invalid of [null, "wake", Object.assign([], wake), { ...wake, siteId: "other" },
    { ...wake, type: "routines.run" }, { ...wake, reason: "startup" }]) {
    assert.equal(isRoutineReconcileMessage({ value: invalid }), false);
  }
});

test("routine startup beacons reject malformed data and retain the committed count and timestamp", () => {
  const beacon = { v: 1, enabled: 0, updatedAt: 1_730_000_000_000 };
  const json = JSON.stringify(beacon);
  assert.deepEqual(parseRoutineBeacon({ text: json.padEnd(4096) }), beacon);
  assert.equal(parseRoutineBeacon({ text: json.padEnd(4097) }), null);
  for (const text of ["{", "null", "7", JSON.stringify({ ...beacon, v: 2 }),
    JSON.stringify({ ...beacon, enabled: 1.5 }), JSON.stringify({ ...beacon, enabled: -1 }),
    JSON.stringify({ ...beacon, updatedAt: 2 ** 53 })]) {
    assert.equal(parseRoutineBeacon({ text }), null, text);
  }
});

test("routine startup beacons enforce the UTF-8 byte limit for multibyte text", () => {
  const beacon = { v: 1, enabled: 2, updatedAt: 123 };
  for (const character of ["é", "😀"]) {
    const json = JSON.stringify({ ...beacon, note: character.repeat(500) });
    const bytes = new TextEncoder().encode(json).byteLength;
    const atLimit = json + " ".repeat(ROUTINE_BEACON_MAX_BYTES - bytes);
    const overLimit = atLimit + " ";
    assert.equal(new TextEncoder().encode(atLimit).byteLength, ROUTINE_BEACON_MAX_BYTES);
    assert.equal(new TextEncoder().encode(overLimit).byteLength, ROUTINE_BEACON_MAX_BYTES + 1);
    assert.ok(overLimit.length < ROUTINE_BEACON_MAX_BYTES, "UTF-16 length would accept the oversized beacon");
    assert.deepEqual(parseRoutineBeacon({ text: atLimit }), beacon);
    assert.equal(parseRoutineBeacon({ text: overLimit }), null);
  }
});

test("routine markers reject extra, missing or invalid fields without accepting a partial marker", () => {
  const marker = { routineId: "daily", runId: "run-37", catchUp: true, slotAt: 1_730_000_000_000 };
  assert.deepEqual(parseRoutineRunMarker({ value: marker }), marker);
  assert.deepEqual(parseRoutineRunMarker({ value: { ...marker, slotAt: null } }), { ...marker, slotAt: null });
  for (const value of [null, "run-37", Object.assign([], marker), { ...marker, extra: 1 },
    { routineId: "daily", runId: "run-37", catchUp: true }, { ...marker, routineId: 1 },
    { ...marker, routineId: "" }, { ...marker, runId: 37 }, { ...marker, runId: "" },
    { ...marker, catchUp: 1 }, { ...marker, slotAt: "1730000000000" },
    { ...marker, slotAt: Infinity }]) {
    assert.equal(parseRoutineRunMarker({ value }), null);
  }
});

test("routine beacons enforce the UTF-8 byte limit for valid multibyte JSON at the exact boundary", () => {
  const beacon = { v: 1, enabled: 1, updatedAt: 1_730_000_000_000 };
  for (const character of ["é", "界", "💡"]) {
    const json = JSON.stringify({ ...beacon, note: character.repeat(1000) });
    const bytes = new TextEncoder().encode(json).byteLength;
    const atLimit = json.padEnd(json.length + ROUTINE_BEACON_MAX_BYTES - bytes);
    assert.equal(new TextEncoder().encode(atLimit).byteLength, ROUTINE_BEACON_MAX_BYTES);
    assert.deepEqual(parseRoutineBeacon({ text: atLimit }), beacon);
    const oversized = `${atLimit} `;
    assert.ok(oversized.length < ROUTINE_BEACON_MAX_BYTES, "UTF-16 length alone would accept this beacon");
    assert.equal(parseRoutineBeacon({ text: oversized }), null);
  }
});

test("routine turns have different durable ids for scheduled and run-now attempts", () => {
  assert.equal(routineUserTurnId({ marker: { runId: "run-37", slotAt: 0 } }), "routine-run-37-user-0");
  assert.equal(routineUserTurnId({ marker: { runId: "run-37", slotAt: null } }), "routine-run-37-user-now");
});
