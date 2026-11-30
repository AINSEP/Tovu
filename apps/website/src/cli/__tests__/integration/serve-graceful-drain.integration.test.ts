import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import { witnessServeDrain } from "../helpers/serve-drain-witness.js";

// EOF exercises the Windows stop protocol on every host; Windows cannot deliver POSIX signals.
const stops = process.platform === "win32" ? ["stdin-eof"] as const : ["stdin-eof", "SIGTERM", "SIGINT"] as const;

for (const stop of stops) {
  test(`serve ${stop}: an admitted save finishes and scope retirement precedes store close`, { timeout: 120_000 }, async t => {
    const evidence = await witnessServeDrain({ stop });
    assert.equal(evidence.workspaceId, "workspace-local");
    assert.deepEqual(evidence.operations, ["register", "withdraw"]);
    assert.equal(evidence.saveStatus, 200, "the in-flight HTTP save must finish during Stop");
    assert.equal(evidence.saveBody, "saved");
    assert.equal(evidence.walBeforeClose, true, "the committed save has a WAL before acknowledgement");
    assert.equal(evidence.probeOpen, true, "the original content kernel stays open pending withdrawal acknowledgement");
    assert.deepEqual(evidence.closeObservation, { scopeRetired: true, saveCommitted: true });
    for (const phase of ["save-entered", "workers-draining", "save-committed", "scope-retired", "store-close-start"]) {
      assert.ok(evidence.phases.includes(phase), `missing shutdown phase: ${phase}`);
    }
    assert.ok(evidence.phases.indexOf("save-entered") < evidence.phases.indexOf("workers-draining"));
    assert.ok(evidence.phases.indexOf("workers-draining") < evidence.phases.indexOf("save-committed"));
    assert.ok(evidence.phases.indexOf("scope-retired") < evidence.phases.indexOf("store-close-start"));
    assert.deepEqual(evidence.exit, { code: 0, signal: null });
    assert.deepEqual(evidence.remainingSidecars, [], "graceful close must checkpoint all three owned databases");
    assert.equal(evidence.savedTitle, "T03 save admitted before Stop");
    assert.doesNotMatch(evidence.diagnostics, /\[shutdown\].*(?:exiting anyway|failed)|withdrawal unavailable|database connection is not open/i);
    // Keep successful cloud witnesses reviewable without logging fixture paths or capabilities.
    t.diagnostic(JSON.stringify({ stop, workspaceId: evidence.workspaceId, phases: evidence.phases,
      saveStatus: evidence.saveStatus, walBeforeClose: evidence.walBeforeClose, probeOpen: evidence.probeOpen,
      closeObservation: evidence.closeObservation, exit: evidence.exit, remainingSidecars: evidence.remainingSidecars }));
  });
}
