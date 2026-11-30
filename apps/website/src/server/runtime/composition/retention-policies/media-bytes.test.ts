import assert from "node:assert/strict";
import test from "node:test";
import { createMediaBytesPolicy, type MediaBytesPolicyRequired, type MediaBytesProbeInput, type MediaBytesProbes } from "./media-bytes.js";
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

function policyWith(required: { entries?: HostBlobGcJournalEntry[]; orphans?: Array<{ sha256: string; storageKey: string }>; probes?: MediaBytesProbes }) {
  const statted: string[] = [];
  const policy = createMediaBytesPolicy({
    gc: { workspaceId: WS, graceMs: 30 * DAY, now: () => NOW, listLegacyOrphans: async () => required.orphans ?? [] },
    journal: { list: async () => required.entries ?? [] },
    probes: required.probes ?? clearProbes(),
    stat: async (storageKey: string) => { statted.push(storageKey); return { size: 100 }; },
    signal: new AbortController().signal,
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

/** Each case changes one port from an otherwise eligible, fully readable file. */
function reportRequired(
  { entries }: { entries: HostBlobGcJournalEntry[] },
  optional: Partial<MediaBytesPolicyRequired> = {},
): MediaBytesPolicyRequired {
  return {
    gc: { workspaceId: WS, graceMs: 30 * DAY, now: () => NOW,
      listLegacyOrphans: async input => { assert.deepEqual(input, { workspaceId: WS }); return []; } },
    journal: { list: async input => { assert.deepEqual(input, { workspaceId: WS }); return entries; } }, probes: clearProbes(),
    stat: async () => ({ size: 100 }), signal: new AbortController().signal, ...optional,
  };
}

for (const probe of ["live", "trashed", "rendition", "forms", "transfer", "recovery"] as const) {
  for (const failure of ["throwing", "rejecting", "non-Error"] as const) {
    test(`${probe}: ${failure} ownership failures keep the file unknown and a later clear read releases it`, async () => {
      const asked: MediaBytesProbeInput[] = [];
      let failing = true;
      const healthy = clearProbes();
      const probes = { ...healthy, [probe]: (input: MediaBytesProbeInput) => {
        asked.push(input);
        if (failing) {
          if (failure === "throwing") throw new Error("ownership read failed");
          return Promise.reject(failure === "rejecting" ? new Error("ownership read failed") : "ownership unavailable");
        }
        return healthy[probe]!(input);
      } };
      const policy = createMediaBytesPolicy(reportRequired({ entries: [entry()] }, { probes }));
      assert.deepEqual(await policy.report(), {
        eligible: { manual: [], trashTtl: [] }, legacyOrphans: [],
        kept: [{ storageKey: "media/ab/abc.png", sha256: "abc", reason: "manual", bytes: 100, why: "unknown" }],
      });
      failing = false;
      assert.deepEqual(await policy.report(), {
        eligible: { manual: [{ storageKey: "media/ab/abc.png", sha256: "abc", reason: "manual", bytes: 100 }], trashTtl: [] },
        kept: [], legacyOrphans: [],
      });
      assert.deepEqual(asked, [
        { workspaceId: WS, sha256: "abc", storageKey: "media/ab/abc.png" },
        { workspaceId: WS, sha256: "abc", storageKey: "media/ab/abc.png" },
      ]);
    });
  }
}

test("a missing recovery reader and an unreadable journal timestamp each keep otherwise unowned bytes", async () => {
  const { recovery: _missing, ...withoutRecovery } = clearProbes();
  const missing = createMediaBytesPolicy(reportRequired({ entries: [entry()] }, { probes: withoutRecovery }));
  const invalidDate = createMediaBytesPolicy(reportRequired({ entries: [entry({ journaledAt: "not-a-date" })] }));
  for (const policy of [missing, invalidDate]) {
    assert.deepEqual((await policy.report()).kept, [
      { storageKey: "media/ab/abc.png", sha256: "abc", reason: "manual", bytes: 100, why: "unknown" },
    ]);
    assert.deepEqual(await policy.measure(), { bytes: 0, items: 0 });
  }
});

test("a file becomes eligible exactly at the configured grace boundary", async () => {
  const cases = [
    { age: 30 * DAY - 1, reasons: ["grace"], measurement: { bytes: 0, items: 0 } },
    { age: 30 * DAY, reasons: [], measurement: { bytes: 100, items: 1 } },
    { age: 30 * DAY + 1, reasons: [], measurement: { bytes: 100, items: 1 } },
  ];
  for (const { age, reasons, measurement } of cases) {
    const policy = createMediaBytesPolicy(reportRequired({ entries: [entry({ journaledAt: new Date(NOW - age).toISOString() })] }));
    const report = await policy.report();
    assert.deepEqual(report.kept.map(item => item.why), reasons);
    assert.deepEqual(await policy.measure(), measurement);
  }
});

for (const failure of ["missing", "throws", "rejects"] as const) {
  test(`blob size ${failure}: preserves item identity and makes the eligible byte total unknown`, async () => {
    const asked: string[] = [];
    const policy = createMediaBytesPolicy(reportRequired({ entries: [entry(), entry({ id: "k2", storageKey: "k2", sha256: "def", reason: "trash-ttl" })] }, {
      stat: (storageKey) => {
        asked.push(storageKey);
        if (storageKey === "k2") return Promise.resolve({ size: 7 });
        if (failure === "throws") throw new Error("stat failed");
        return failure === "rejects" ? Promise.reject("stat unavailable") : Promise.resolve(null);
      },
    }));
    assert.deepEqual(await policy.report(), {
      eligible: { manual: [{ storageKey: "media/ab/abc.png", sha256: "abc", reason: "manual", bytes: null }],
        trashTtl: [{ storageKey: "k2", sha256: "def", reason: "trash-ttl", bytes: 7 }] },
      kept: [], legacyOrphans: [],
    });
    assert.deepEqual(await policy.measure(), { bytes: null, items: 2 });
    assert.deepEqual(asked, ["media/ab/abc.png", "k2", "media/ab/abc.png", "k2"]);
  });
}

for (const source of ["journal", "orphans"] as const) {
  test(`a failed ${source} listing propagates its cause instead of reporting empty storage`, async () => {
    const failure = new Error(`${source} read failed`);
    const base = reportRequired({ entries: [] });
    const required = source === "journal"
      ? { ...base, journal: { list: async () => { throw failure; } } }
      : { ...base, gc: { ...base.gc, listLegacyOrphans: async () => { throw failure; } } };
    const policy = createMediaBytesPolicy(required);
    await assert.rejects(policy.report(), error => error === failure);
    await assert.rejects(policy.measure(), error => error === failure);
  });
}

test("shutdown aborts reports before ownership and size reads for journal rows or legacy orphans", async () => {
  const controller = new AbortController();
  controller.abort();
  const statted: string[] = [];
  const probed: MediaBytesProbeInput[] = [];
  const stat = async (storageKey: string) => { statted.push(storageKey); return { size: 100 }; };
  const required = reportRequired({ entries: [entry()] }, { signal: controller.signal, stat,
    probes: clearProbes({ live: async input => { probed.push(input); return false; } }) });
  const journaled = createMediaBytesPolicy(required);
  const orphans = createMediaBytesPolicy({ ...required, journal: { list: async () => [] },
    gc: { ...required.gc, listLegacyOrphans: async () => [{ sha256: "old", storageKey: "old" }] } });
  for (const policy of [journaled, orphans]) {
    await assert.rejects(policy.report(), { name: "Error", message: "The storage report stopped because the site is shutting down." });
  }
  assert.deepEqual(probed, []);
  assert.deepEqual(statted, []);
});
