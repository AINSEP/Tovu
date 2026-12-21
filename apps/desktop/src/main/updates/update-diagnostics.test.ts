/**
 * @file The local update-diagnostics record: explicit events and validated fields only, bounded
 * reads and writes, serialized fail-open persistence, and the startup version verdict.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_UPDATE_DIAGNOSTIC_EVENTS, MAX_UPDATE_DIAGNOSTICS_BYTES,
  compareStartupVersion, createUpdateDiagnostics, parseUpdateDiagnostics, wrapUpdateReadyPrompt,
} from "./update-diagnostics.ts";
import type { UpdateDiagnosticEntry, UpdateDiagnosticsRecord } from "./update-diagnostics.ts";

const FILE = "/Users/example/Library/Application Support/Tovu/update-diagnostics.json";

function harness({ stored = null, writeFails = false, readFails = false }: {
  stored?: string | null; writeFails?: boolean; readFails?: boolean;
} = {}) {
  const writes: UpdateDiagnosticsRecord[] = [];
  let current = stored;
  const diagnostics = createUpdateDiagnostics({ filePath: FILE,
    readText: async () => { if (readFails) throw new Error(`${FILE} leaked`); return current; },
  }, { now: () => 100, writeJson: async ({ filePath, data }) => {
    assert.equal(filePath, FILE);
    if (writeFails) throw new Error(`disk full at ${FILE}`);
    writes.push(JSON.parse(JSON.stringify(data)) as UpdateDiagnosticsRecord);
    current = JSON.stringify(data);
  } });
  return { diagnostics, writes };
}

test("only explicit events and validated fields survive a malformed file", () => {
  const record = parseUpdateDiagnostics({ text: JSON.stringify({ schema: 1, heldTargetVersion: 42, observedStartupVersion: "2.0.0",
    extra: "dropped",
    events: [
      { event: "prompt_requested", at: 5, version: "1.2.3" },
      { event: "restart_blocked_other_instances", at: 6, otherInstances: 2, platform: "darwin" },
      { event: "made_up", at: 5 },
      { event: "restart_requested", at: -1 },
      { event: "startup_version_observed", at: 7, version: "not a version" },
      { event: "prompt_requested", at: 8, version: "1.2.3-beta.1" },
      "junk",
    ] }) });
  assert.deepEqual(record, { schema: 1, observedStartupVersion: "2.0.0", events: [
    { event: "prompt_requested", at: 5, version: "1.2.3" },
    { event: "restart_blocked_other_instances", at: 6, platform: "darwin", otherInstances: 2 },
  ] });
  assert.deepEqual(parseUpdateDiagnostics({ text: "not json" }), { schema: 1, events: [] });
});

test("invalid input at write time is reprojected away, never persisted raw", async () => {
  const h = harness({ stored: JSON.stringify({ schema: 1, events: [], heldTargetVersion: "2.0.0" }) });
  await h.diagnostics.recordEntry({ entry: { event: "prompt_failed", at: 1, version: "PRIVATE raw string",
    platform: "/Users/example", otherInstances: -4, extra: "dropped" } as unknown as UpdateDiagnosticEntry });
  await h.diagnostics.holdFinalQuit({ version: "not a version", platform: "/Users/example" });
  const text = JSON.stringify(h.writes);
  assert.ok(!text.includes("PRIVATE"));
  assert.ok(!text.includes("/Users"));
  assert.equal(h.writes.length, 1, "the invalid entry is dropped whole; only the hold is written");
  assert.deepEqual(h.writes[0]!.events, [{ event: "final_quit_held_for_update", at: 100 }]);
  assert.equal(h.writes[0]!.heldTargetVersion, "2.0.0", "an invalid version leaves the valid target in place");
});

test("consecutive unawaited prompt, hold and startup writes stay serialized and valid", async () => {
  // An earlier launch recorded only its startup version; nothing was held yet.
  const h = harness({ stored: JSON.stringify({ schema: 1, events: [], observedStartupVersion: "1.0.0" }) });
  // Fired without awaiting, in the order the app really hits them: the wrapper's two entries are
  // separate writes (an await sits between them), so they are queued here as separate calls.
  const writes = [
    h.diagnostics.recordEntry({ entry: { event: "prompt_requested", at: 1, version: "2.0.0" } }),
    h.diagnostics.recordEntry({ entry: { event: "restart_requested", at: 2, version: "2.0.0" } }),
    h.diagnostics.holdFinalQuit({ version: "2.0.0", platform: "darwin" }),
    h.diagnostics.recordStartupVersion({ version: "1.0.0" }).then((verdict) => { assert.equal(verdict.kind, "unchanged"); }),
  ];
  await Promise.all(writes);
  assert.equal(h.writes.length, writes.length, "one write per call, none lost or reordered");
  assert.deepEqual(h.writes.map((write) => write.events.map((row) => row.event)), [
    ["prompt_requested"],
    ["prompt_requested", "restart_requested"],
    ["prompt_requested", "restart_requested", "final_quit_held_for_update"],
    ["prompt_requested", "restart_requested", "final_quit_held_for_update", "startup_unchanged"],
  ]);
  assert.equal(h.writes[0]!.promptedVersion, "2.0.0");
  assert.equal(h.writes[0]!.heldTargetVersion, undefined);
  assert.equal(h.writes[2]!.heldTargetVersion, "2.0.0");
  assert.equal(h.writes[3]!.observedStartupVersion, "1.0.0");
  assert.equal(h.writes[3]!.heldTargetVersion, "2.0.0", "an unchanged startup keeps the target pending");
  for (const write of h.writes) {
    assert.equal(parseUpdateDiagnostics({ text: JSON.stringify(write) }).events.length, write.events.length, "every written record parses back");
  }
});

test("unreadable or oversized state loads empty, and a failed write is swallowed", async () => {
  const unreadable = harness({ readFails: true });
  assert.deepEqual((await unreadable.diagnostics.load({})).events, []);
  await unreadable.diagnostics.recordStartupVersion({ version: "1.0.0" });
  assert.deepEqual(unreadable.writes, [], "a read failure must not overwrite the previous record");
  const record = { schema: 1, events: [{ event: "prompt_requested", at: 1, version: "1.2.3" }] };
  const oversized = JSON.stringify({ ...record, padding: "x".repeat(MAX_UPDATE_DIAGNOSTICS_BYTES) });
  assert.ok(oversized.length > MAX_UPDATE_DIAGNOSTICS_BYTES);
  assert.deepEqual((await harness({ stored: oversized }).diagnostics.load({})).events, []);
  const multibyte = JSON.stringify({ ...record, padding: "é".repeat(MAX_UPDATE_DIAGNOSTICS_BYTES / 2) });
  assert.ok(multibyte.length < MAX_UPDATE_DIAGNOSTICS_BYTES);
  assert.deepEqual(parseUpdateDiagnostics({ text: multibyte }).events, []);
  await assert.doesNotReject(harness({ writeFails: true }).diagnostics.recordEntry({ entry: { event: "prompt_requested", at: 1 } }));
});

test("events are capped at the newest ones", async () => {
  const h = harness();
  for (let i = 0; i < MAX_UPDATE_DIAGNOSTIC_EVENTS + 5; i += 1) await h.diagnostics.recordEntry({ entry: { event: "prompt_requested", at: i } });
  const last = h.writes[h.writes.length - 1]!;
  assert.equal(last.events.length, MAX_UPDATE_DIAGNOSTIC_EVENTS);
  assert.equal(last.events[0]!.at, 5);
  for (const write of h.writes) assert.ok(Buffer.byteLength(JSON.stringify(write, null, 2)) <= MAX_UPDATE_DIAGNOSTICS_BYTES);
  await h.diagnostics.recordEntry({ entry: { event: "prompt_failed", at: -1 } });
  assert.deepEqual(await h.diagnostics.load({}), last, "an invalid event cannot evict a valid one");
});

test("a startup version is compared only with a valid, distinct prior version and held target", () => {
  const held: UpdateDiagnosticsRecord = { schema: 1, events: [], heldTargetVersion: "2.0.0", observedStartupVersion: "1.0.0" };
  assert.deepEqual(compareStartupVersion({ record: held, observedVersion: "1.0.0" }), { kind: "unchanged", version: "1.0.0" });
  assert.deepEqual(compareStartupVersion({ record: held, observedVersion: "2.0.0" }), { kind: "updated_to_target", target: "2.0.0" });
  assert.deepEqual(compareStartupVersion({ record: held, observedVersion: "1.5.0" }), { kind: "changed_to_other", from: "1.0.0", to: "1.5.0" });
  const promptedOnly: UpdateDiagnosticsRecord = { schema: 1, events: [], promptedVersion: "2.0.0" };
  assert.deepEqual(compareStartupVersion({ record: promptedOnly, observedVersion: "1.0.0" }), { kind: "unconfirmed", version: "1.0.0" });
  const samePriorAndTarget: UpdateDiagnosticsRecord = { schema: 1, events: [], heldTargetVersion: "2.0.0", observedStartupVersion: "2.0.0" };
  assert.equal(compareStartupVersion({ record: samePriorAndTarget, observedVersion: "3.0.0" }).kind,
    "unconfirmed", "a prior equal to the target is not a comparison base");
});

test("a sibling unchanged launch keeps the pending target; a match or another version clears it", async () => {
  const stored = (heldTargetVersion: string, observedStartupVersion: string) =>
    harness({ stored: JSON.stringify({ schema: 1, events: [], heldTargetVersion, observedStartupVersion }) });
  const kept = stored("2.0.0", "1.0.0");
  assert.equal((await kept.diagnostics.recordStartupVersion({ version: "1.0.0" })).kind, "unchanged");
  assert.equal(kept.writes[kept.writes.length - 1]!.heldTargetVersion, "2.0.0");
  const matched = stored("2.0.0", "1.0.0");
  assert.equal((await matched.diagnostics.recordStartupVersion({ version: "2.0.0" })).kind, "updated_to_target");
  assert.equal(matched.writes[matched.writes.length - 1]!.heldTargetVersion, undefined);
  const other = stored("2.0.0", "1.0.0");
  assert.equal((await other.diagnostics.recordStartupVersion({ version: "1.5.0" })).kind, "changed_to_other");
  assert.equal(other.writes[other.writes.length - 1]!.heldTargetVersion, undefined);
});

test("the final-quit hold latches once per process, replacing a stale target from an earlier launch", async () => {
  const h = harness({ stored: JSON.stringify({ schema: 1, events: [], heldTargetVersion: "2.0.0" }) });
  await h.diagnostics.holdFinalQuit({ version: "3.0.0", platform: "darwin" });
  await h.diagnostics.holdFinalQuit({ version: "4.0.0", platform: "darwin" });
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0]!.heldTargetVersion, "3.0.0");
  assert.deepEqual(h.writes[0]!.events.map((row) => row.event), ["final_quit_held_for_update"]);
});

test("the prompt wrapper records each outcome and rethrows the original failure", async () => {
  const entries: string[] = [];
  const record = async ({ entry }: { entry: UpdateDiagnosticEntry }) => { entries.push(entry.event); };
  const options = { now: () => 1 };
  assert.equal(await wrapUpdateReadyPrompt({ prompt: async () => true, record }, options)({ version: "2.0.0" }), true);
  assert.equal(await wrapUpdateReadyPrompt({ prompt: async () => false, record }, options)({ version: "2.0.0" }), false);
  const failure = new Error("dialog closed");
  await assert.rejects(wrapUpdateReadyPrompt({ prompt: async () => { throw failure; }, record }, options)({ version: "2.0.0" }),
    (error) => error === failure);
  assert.deepEqual(entries, ["prompt_requested", "restart_requested", "prompt_requested", "restart_not_requested", "prompt_requested", "prompt_failed"]);
});

test("a broken recorder cannot prevent the prompt or replace its failure", async () => {
  const options = { now: () => 1 };
  const args = { version: "2.0.0" };
  const record = () => { throw new Error("recorder unavailable"); };
  assert.equal(await wrapUpdateReadyPrompt({ prompt: async () => true, record }, options)(args), true);
  const failure = new Error("dialog closed");
  await assert.rejects(wrapUpdateReadyPrompt({
    prompt: async () => { throw failure; }, record: async () => record(),
  }, options)(args), (error) => error === failure);
});
