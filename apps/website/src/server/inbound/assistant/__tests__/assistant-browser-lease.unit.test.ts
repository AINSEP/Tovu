import assert from "node:assert/strict";
import test from "node:test";
import { createExclusiveRunLease } from "@jini-ai/daemon/exclusive-run-lease";
import { claimBrowserForRun, releaseBrowserForRun, releasingBrowserToo } from "../assistant-browser-lease.js";

test("browser claims are reentrant for the holder and a foreign release cannot free its browser", () => {
  const lease = createExclusiveRunLease({});
  assert.equal(claimBrowserForRun({ lease, runId: "owner-run" }), true);
  assert.equal(claimBrowserForRun({ lease, runId: "owner-run" }), true);
  assert.equal(claimBrowserForRun({ lease, runId: "other-run" }), false);
  releaseBrowserForRun({ lease, runId: "other-run" });
  assert.equal(lease.holder(), "owner-run");
  assert.equal(claimBrowserForRun({ lease, runId: "other-run" }), false);
  releaseBrowserForRun({ lease, runId: "owner-run" });
  assert.equal(claimBrowserForRun({ lease, runId: "other-run" }), true);
  assert.equal(lease.holder(), "other-run");
});

test("combined cleanup releases accepted work before making the browser available to another run", () => {
  const lease = createExclusiveRunLease({});
  claimBrowserForRun({ lease, runId: "held-run" });
  const holdersAtWorkRelease: (string | undefined)[] = [];
  const release = releasingBrowserToo({ lease, runId: "held-run", release: () => { holdersAtWorkRelease.push(lease.holder()); } });
  assert.deepEqual(holdersAtWorkRelease, []);
  assert.equal(lease.holder(), "held-run");
  release();
  assert.deepEqual(holdersAtWorkRelease, ["held-run"]);
  assert.equal(lease.holder(), undefined);
  assert.equal(claimBrowserForRun({ lease, runId: "next-run" }), true);
});

test("a scope without a browser lease permits concurrent runs and still releases accepted work", () => {
  assert.equal(claimBrowserForRun({ lease: undefined, runId: "one" }), true);
  assert.equal(claimBrowserForRun({ lease: undefined, runId: "two" }), true);
  let releases = 0;
  const release = releasingBrowserToo({ lease: undefined, runId: "one", release: () => { releases++; } });
  releaseBrowserForRun({ lease: undefined, runId: "two" });
  release();
  assert.equal(releases, 1);
});
