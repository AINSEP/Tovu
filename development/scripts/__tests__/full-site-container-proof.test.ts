import assert from "node:assert/strict";
import test from "node:test";
import { runFullSiteContainerProof, type FullSiteProofRuntime, type FullSiteProofObservation } from "../../e2e/support/full-site-container-proof.js";

const freshMarker = "container-proof-fresh";
const repeatMarker = "container-proof-repeat";

function fixture({ badPhase, reuseId = false, cleanupFails = false }: {
  badPhase?: "fresh" | "repeat" | "restart"; reuseId?: boolean; cleanupFails?: boolean;
} = {}, _optional = {}) {
  const calls: string[] = [];
  const records: Array<Record<string, unknown>> = [];
  let phase = "fresh", marker = freshMarker, added = false, boots = 0;
  const runtime: FullSiteProofRuntime = {
    prepare: async () => { calls.push("prepare"); },
    start: async (args) => {
      phase = args.phase; calls.push(`start:${phase}`); boots++;
      return { containerId: reuseId ? "container-1" : `container-${boots}`, volume: "proof-sites", imageId: "sha256:image" };
    },
    observe: async (args) => {
      calls.push(`observe:${phase}`);
      const observation: FullSiteProofObservation = {
        page: { status: 200, ready: marker === args.marker, markerPresent: marker === args.marker,
          previousMarkerAbsent: marker !== args.previousMarker, sha256: "a".repeat(64), bytes: 100, readFailed: false },
        databaseOk: true, seedUploadOk: true, addedUploadOk: added,
      };
      if (phase === badPhase) observation.page.ready = false;
      return observation;
    },
    edit: async (args) => { calls.push("edit"); marker = args.marker; added = true; },
    removeContainer: async () => { calls.push("remove"); },
    cleanup: async () => { calls.push("cleanup"); if (cleanupFails) throw new Error("Could not remove proof volume"); },
  };
  const record = async (data: Record<string, unknown>) => { records.push(data); };
  return { runtime, calls, records, record };
}

test("full-site proof observes fresh, edited replacement and another restart on the same volume", async () => {
  const f = fixture();
  await runFullSiteContainerProof({ runtime: f.runtime, freshMarker, repeatMarker, record: f.record });
  assert.deepEqual(f.calls, ["prepare", "start:fresh", "observe:fresh", "edit", "remove", "start:repeat",
    "observe:repeat", "remove", "start:restart", "observe:restart", "cleanup"]);
  assert.deepEqual(f.records.map(r => r.phase), ["fresh", "repeat", "restart"]);
  assert.deepEqual(f.records.map(r => r.containerId), ["container-1", "container-2", "container-3"]);
  assert.ok(f.records.every(r => r.volume === "proof-sites"));
});

for (const badPhase of ["fresh", "repeat", "restart"] as const) {
  test(`full-site proof retains ${badPhase} observation and cleans up after failed HTTP witness`, async () => {
    const f = fixture({ badPhase });
    await assert.rejects(runFullSiteContainerProof({ runtime: f.runtime, freshMarker, repeatMarker, record: f.record }),
      new RegExp(`${badPhase}.*homepage`));
    assert.equal(f.records.at(-1)?.phase, badPhase);
    assert.equal(f.calls.at(-1), "cleanup");
    assert.equal(f.calls.filter(call => call === "edit").length, badPhase === "fresh" ? 0 : 1);
  });
}

for (const field of ["databaseOk", "seedUploadOk", "addedUploadOk"] as const) {
  test(`full-site proof refuses a repeat deployment with failed ${field}`, async () => {
    const f = fixture();
    const observe = f.runtime.observe;
    f.runtime.observe = async args => {
      const observation = await observe(args);
      if (args.previousMarker) observation[field] = false;
      return observation;
    };
    await assert.rejects(runFullSiteContainerProof({ runtime: f.runtime, freshMarker, repeatMarker, record: f.record }),
      /repeat.*persisted/);
    assert.equal(f.records.at(-1)?.phase, "repeat");
    assert.equal(f.calls.at(-1), "cleanup");
  });
}

test("full-site proof refuses container reuse and a changed sites volume", async () => {
  for (const changedVolume of [false, true]) {
    const f = fixture({ reuseId: !changedVolume });
    const start = f.runtime.start;
    f.runtime.start = async args => ({ ...await start(args),
      ...(changedVolume && args.phase !== "fresh" ? { volume: "different-volume" } : {}) });
    await assert.rejects(runFullSiteContainerProof({ runtime: f.runtime, freshMarker, repeatMarker, record: f.record }),
      /replacement.*container|same.*volume/);
    assert.equal(f.calls.at(-1), "cleanup");
  }
});

test("full-site proof attempts cleanup after preparation or mutation fails without retrying writes", async () => {
  for (const operation of ["prepare", "edit"] as const) {
    const f = fixture();
    let attempts = 0;
    f.runtime[operation] = async () => { attempts++; throw new Error(`Fixture ${operation} failure`); };
    await assert.rejects(runFullSiteContainerProof({ runtime: f.runtime, freshMarker, repeatMarker, record: f.record }),
      new RegExp(operation));
    assert.equal(attempts, 1);
    assert.equal(f.calls.at(-1), "cleanup");
  }
});

test("full-site proof treats cleanup failure as a failed run", async () => {
  const f = fixture({ cleanupFails: true });
  await assert.rejects(runFullSiteContainerProof({ runtime: f.runtime, freshMarker, repeatMarker, record: f.record }),
    /remove proof volume/);
  assert.equal(f.records.length, 3);
});
