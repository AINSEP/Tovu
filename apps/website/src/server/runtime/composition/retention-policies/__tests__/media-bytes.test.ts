import assert from "node:assert/strict";
import test from "node:test";
import { createMediaBytesPolicy, type MediaBytesProbes, type MediaBytesPolicyRequired } from "../media-bytes.js";
import type { HostBlobGcJournalEntry } from "#src/platform/db/repos/blob-gc-journal";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 25);
const WS = "ws-1";

const entry = (over: Partial<HostBlobGcJournalEntry> = {}): HostBlobGcJournalEntry => ({
  id: "media/ab/abc.png", workspaceId: WS, sha256: "abc", storageKey: "media/ab/abc.png",
  kind: "original", reason: "manual", journaledAt: new Date(NOW - 31 * DAY).toISOString(), ...over,
});

/** Every probe bound and answering "not referenced", so one override is the only thing that differs. */
const clearProbes = (over: Partial<MediaBytesProbes> = {}): MediaBytesProbes => ({
  live: async () => false, trashed: async () => false, rendition: async () => false,
  forms: async () => false, transfer: async () => false, recovery: async () => ({ protectedRestorePointAgeMs: null }), ...over,
});

function policyWith(required: { entries?: HostBlobGcJournalEntry[]; orphans?: Array<{ sha256: string; storageKey: string }>; probes?: MediaBytesProbes }, optional: Partial<Pick<MediaBytesPolicyRequired, "stat" | "signal">> = {}) {
  const statted: string[] = [];
  const policy = createMediaBytesPolicy({
    gc: { workspaceId: WS, graceMs: 30 * DAY, now: () => NOW, listLegacyOrphans: async () => required.orphans ?? [] },
    journal: { list: async () => required.entries ?? [] },
    probes: required.probes ?? clearProbes(),
    stat: async (storageKey: string) => { statted.push(storageKey); return { size: 100 }; },
    signal: new AbortController().signal,
    ...optional,
  }, {});
  return { policy, statted };
}

test("eligible only when every probe is bound and clear past grace; manual and Trash TTL stay apart", async () => {
  const { policy } = policyWith({ entries: [entry(), entry({ storageKey: "k2", id: "k2", sha256: "def", reason: "trash-ttl" })] });
  const report = await policy.report();
  assert.deepEqual(report.eligible.manual.map(item => item.storageKey), ["media/ab/abc.png"]);
  assert.deepEqual(report.eligible.trashTtl.map(item => item.storageKey), ["k2"]);
  assert.deepEqual(await policy.measure(), { bytes: 200, items: 2 });
});

test("grace keeps a file until the exact configured boundary", async () => {
  for (const age of [30 * DAY - 1, 30 * DAY, 30 * DAY + 1]) {
    const row = entry({ journaledAt: new Date(NOW - age).toISOString() });
    const { policy } = policyWith({ entries: [row] });
    const report = await policy.report();
    assert.deepEqual(report.kept.map(item => item.why), age < 30 * DAY ? ["grace"] : []);
    assert.deepEqual(report.eligible.manual.map(item => item.storageKey), age < 30 * DAY ? [] : [row.storageKey]);
  }
});

test("the first owner holding bytes wins and every queried owner receives the journal identity", async () => {
  const calls: unknown[] = [];
  const row = entry({ workspaceId: "other-workspace", sha256: "owned-sha", storageKey: "owned-key" });
  const { policy } = policyWith({ entries: [row], probes: clearProbes({
    live: async input => { calls.push(["live", input]); return false; },
    trashed: async input => { calls.push(["trashed", input]); return true; },
    rendition: async () => assert.fail("later owners must not override a known hold"),
  }) });
  assert.deepEqual((await policy.report()).kept, [{ storageKey: "owned-key", sha256: "owned-sha", reason: "manual", bytes: 100, why: "trashed" }]);
  assert.deepEqual(calls, [
    ["live", { workspaceId: "other-workspace", sha256: "owned-sha", storageKey: "owned-key" }],
    ["trashed", { workspaceId: "other-workspace", sha256: "owned-sha", storageKey: "owned-key" }],
  ]);
});

test("an unreadable recovery probe or journal date keeps the file as unknown", async () => {
  const cases = [
    { entries: [entry()], probes: clearProbes({ recovery: undefined }) },
    { entries: [entry()], probes: clearProbes({ recovery: async () => { throw new Error("restore journal locked"); } }) },
    { entries: [entry({ journaledAt: "unreadable" })], probes: clearProbes() },
  ];
  for (const input of cases) {
    const report = await policyWith(input).policy.report();
    assert.deepEqual(report.eligible, { manual: [], trashTtl: [] });
    assert.deepEqual(report.kept.map(item => item.why), ["unknown"]);
  }
});

test("unknown blob sizes propagate to the measurement without dropping eligible files", async () => {
  const rows = [entry(), entry({ id: "second", storageKey: "second", reason: "trash-ttl" })];
  const missing: MediaBytesPolicyRequired["stat"] = async () => null;
  const failing: MediaBytesPolicyRequired["stat"] = async () => { throw new Error("blob offline"); };
  for (const unknownSize of [missing, failing]) {
    const { policy } = policyWith({ entries: rows }, { stat: key => key === "second" ? unknownSize(key) : Promise.resolve({ size: 7 }) });
    const report = await policy.report();
    assert.deepEqual(report.eligible.manual.map(item => item.bytes), [7]);
    assert.deepEqual(report.eligible.trashTtl.map(item => item.bytes), [null]);
    assert.deepEqual(await policy.measure(), { bytes: null, items: 2 });
  }
});

test("shutdown stops before inspecting either journaled files or legacy orphans", async () => {
  for (const input of [{ entries: [entry()] }, { orphans: [{ sha256: "legacy", storageKey: "legacy" }] }]) {
    const controller = new AbortController();
    controller.abort();
    const { policy, statted } = policyWith(input, { signal: controller.signal });
    await assert.rejects(policy.report(), { name: "Error", message: "The storage report stopped because the site is shutting down." });
    assert.deepEqual(statted, []);
  }
});

test("trashed-media reference kept", async () => {
  const { policy } = policyWith({ entries: [entry()], probes: clearProbes({ trashed: async () => true }) });
  const report = await policy.report();
  assert.deepEqual(report.eligible, { manual: [], trashTtl: [] });
  assert.deepEqual(report.kept.map(item => item.why), ["trashed"]);
  assert.deepEqual(await policy.measure(), { bytes: 0, items: 0 });
});

test("an unbound probe keeps the bytes as unknown, never eligible", async () => {
  const { forms: _unbound, ...rest } = clearProbes();
  const { policy } = policyWith({ entries: [entry()], probes: rest });
  assert.deepEqual((await policy.report()).kept.map(item => item.why), ["unknown"]);
});

test("legacy orphan reported, not removed", async () => {
  const { policy, statted } = policyWith({ orphans: [{ sha256: "old", storageKey: "media/ol/old.jpg" }] });
  const report = await policy.report();
  assert.deepEqual(report.legacyOrphans.map(item => ({ storageKey: item.storageKey, reason: item.reason })), [{ storageKey: "media/ol/old.jpg", reason: null }]);
  assert.deepEqual(report.eligible, { manual: [], trashTtl: [] });
  assert.deepEqual(await policy.measure(), { bytes: 0, items: 0 });
  assert.equal("sweep" in policy, false, "the media policy has no sweep");
  assert.ok(statted.includes("media/ol/old.jpg"), "orphan bytes are measured for the report");
});

test("protected restore point extends grace", async () => {
  const held = clearProbes({ recovery: async () => ({ protectedRestorePointAgeMs: 40 * DAY }) });
  const { policy } = policyWith({ entries: [entry()], probes: held });
  assert.deepEqual((await policy.report()).kept.map(item => item.why), ["grace"]);
  const { policy: released } = policyWith({ entries: [entry({ journaledAt: new Date(NOW - 41 * DAY).toISOString() })], probes: held });
  assert.equal((await released.report()).eligible.manual.length, 1);
});
