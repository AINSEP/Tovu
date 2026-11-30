import assert from "node:assert/strict";
import test from "node:test";
import { context } from "./pull-tool-fixture.js";
import { answerPull, assertImport, EXECUTE, executePull, pullObservationFixture } from "./pull-observation.fixture.js";

test("a confirmed assistant pull scopes restore capture and application under one tool import", async () => {
  const h = await pullObservationFixture();
  const result = await executePull({ h });
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.deepEqual(result.output, { executed: true, counts: { create: 1, update: 0, unchanged: 0, blocked: 0 },
    entities: [{ entityKey: "pull-fixture:private-item-canary", title: "private-title-canary", outcome: "created", reason: null }] });
  assert.equal(h.destination.get("private-item-canary")?.title, "private-title-canary");
  assert.deepEqual(h.effects, ["capture", "apply"]);
  assert.deepEqual(h.effectScopes, ["site.import", "site.import"]);
  assert.equal(h.restorePoints.size, 1);
  assert.equal(h.applied.length, 1);
  assertImport({ h, outcome: { outcome: "completed", failed: false } });
  assert.deepEqual(h.logs, []);
  assert.deepEqual(h.observed.reports, []);
});

test("an assistant import stays open until its original application settles", { timeout: 10_000 }, async () => {
  const h = await pullObservationFixture();
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const apply = h.deps.publishContentApplyPort.applyReport;
  h.deps.publishContentApplyPort.applyReport = async required => { reached.resolve(); await release.promise; return apply(required); };
  const pending = executePull({ h });
  try {
    assert.equal(await Promise.race([reached.promise.then(() => "apply"), pending.then(() => "settled")]), "apply");
    assert.deepEqual(h.observed.imports().map(entry => entry.ends), [[]]);
    assert.equal(h.restorePoints.size, 1);
    assert.equal(h.applied.length, 0);
  } finally { release.resolve(); }
  assert.equal((await pending).status, "completed");
  assert.deepEqual(h.effects, ["capture", "apply"]);
  assertImport({ h, outcome: { outcome: "completed", failed: false } });
});

test("a returned assistant apply refusal keeps its stored outcome and ends the import refused", async () => {
  const h = await pullObservationFixture();
  const apply = h.deps.publishContentApplyPort.applyReport;
  h.deps.publishContentApplyPort.applyReport = async required => {
    const report = { ...required.report, refused: true, refusalReason: "private-refusal-canary",
      rows: required.report.rows.map(row => ({ ...row, writes: false, outcome: "blocked" as const, reason: "private-refusal-canary" })) };
    await apply({ ...required, report });
    return { runId: "applied-run", report, changeSetIds: [], retiredChangeSetIds: [], repointChangeSetIds: [], menuLinksUpdated: 0, menuLinksNotUpdated: [], verificationProblems: [] };
  };
  const result = await executePull({ h });
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.deepEqual(result.output, { executed: true, counts: { create: 0, update: 0, unchanged: 0, blocked: 1 }, entities: [
    { entityKey: "pull-fixture:private-item-canary", title: "private-title-canary", outcome: "blocked", reason: "private-refusal-canary" }] });
  assert.equal(h.destination.size, 0);
  assert.deepEqual(h.effects, ["capture", "apply"]);
  assertImport({ h, outcome: { outcome: "refused", failed: false } });
  assert.deepEqual(h.logs, []);
  assert.deepEqual(h.observed.reports, []);
});

test("a declined assistant pull leaves content untouched and opens no import", async () => {
  const h = await pullObservationFixture();
  const result = await executePull({ h }, { decision: "cancel" });
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.deepEqual(result.output, { executed: false, cancelled: true, note: "The user cancelled. Nothing was changed." });
  assert.deepEqual(h.effects, []);
  assert.equal(h.restorePoints.size, 0);
  assert.equal(h.destination.size, 0);
  assert.deepEqual(h.observed.imports(), []);
  assert.deepEqual(h.observed.reports, []);
});

test("a stale assistant plan keeps its existing refusal before opening an import", async () => {
  const h = await pullObservationFixture();
  const result = await h.call({ toolId: EXECUTE, input: { bundleId: h.bundleId } }, { onSurface: async surface => {
    h.destination.set("private-item-canary", { version: 1, hash: "private-concurrent-canary", title: "Concurrent edit" });
    answerPull({ h, surface, decision: "confirm" });
  } });
  assert.equal(result.status, "failed", JSON.stringify(result));
  assert.equal(result.error, "The local content changed after the dialog was shown. Run publish_content_execute_pull again to review a fresh plan.");
  assert.deepEqual(h.effects, []);
  assert.equal(h.restorePoints.size, 0);
  assert.deepEqual(h.observed.imports(), []);
  assert.deepEqual(h.logs, []);
  assert.deepEqual(h.observed.reports, []);
});

test("an unconfigured assistant pull retains its successful no-op telemetry behavior", async () => {
  const h = await pullObservationFixture({}, { disabled: true });
  const result = await executePull({ h });
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal(h.destination.get("private-item-canary")?.title, "private-title-canary");
  assert.deepEqual(h.effects, ["capture", "apply"]);
  assert.deepEqual(h.observed.imports(), []);
  assert.deepEqual(h.observed.reports, []);
  assert.deepEqual(h.logs, []);
});

test("a caller without an import observation port retains its confirmed pull behavior", async () => {
  const h = await pullObservationFixture({}, { unconfigured: true });
  const result = await executePull({ h });
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.deepEqual(h.effects, ["capture", "apply"]);
  assert.deepEqual(h.effectScopes, ["tool.call", "tool.call"]);
  assert.equal(h.destination.get("private-item-canary")?.title, "private-title-canary");
  assert.deepEqual(h.observed.imports(), []);
  assert.deepEqual(h.logs, []);
  assert.deepEqual(h.observed.reports, []);
});

test("two assistant compositions keep import observation with their owning site's port", async () => {
  const first = await pullObservationFixture(), second = await pullObservationFixture();
  assert.equal((await executePull({ h: first })).status, "completed");
  assertImport({ h: first, outcome: { outcome: "completed", failed: false } });
  assert.deepEqual(second.observed.imports(), []);
  assert.equal((await executePull({ h: second })).status, "completed");
  assertImport({ h: first, outcome: { outcome: "completed", failed: false } });
  assertImport({ h: second, outcome: { outcome: "completed", failed: false } });
  assert.deepEqual(first.effects, ["capture", "apply"]);
  assert.deepEqual(second.effects, ["capture", "apply"]);
});

test("an assistant apply exception keeps one existing tool incident and its error ID", async () => {
  const h = await pullObservationFixture(), failure = new Error("private-apply-canary");
  h.deps.publishContentApplyPort.applyReport = async () => { throw failure; };
  const result = await executePull({ h });
  assert.equal(result.status, "failed", JSON.stringify(result));
  assertImport({ h, outcome: { outcome: "failed", failed: true } });
  assert.equal(h.originals.length, 1);
  assert.ok(h.originals[0] instanceof Error);
  assert.equal(h.originals[0].name, "ToolExecutionFailure", "the existing executor rebuilds failed-result errors before reporting");
  assert.equal(h.logs.length, 1);
  assert.equal(h.observed.reports.length, 1);
  const errorId = h.observed.reports[0]!.context.attributes?.incidentId;
  assert.equal(typeof errorId, "string");
  assert.ok(result.error?.includes(String(errorId)), "the tool result retains the owning reporter's error ID");
  assert.ok(JSON.stringify(h.logs).includes(String(errorId)), "the host record retains that same error ID");
  assert.equal(h.restorePoints.size, 1);
  assert.equal(h.applied.length, 0);
});

test("a restore capture failure ends the assistant import failed before applying any content", async () => {
  const h = await pullObservationFixture();
  h.deps.dbOps.captureRestorePoint = async () => { h.effects.push("failed-capture"); throw new Error("private-capture-canary"); };
  const result = await executePull({ h });
  assert.equal(result.status, "failed", JSON.stringify(result));
  assertImport({ h, outcome: { outcome: "failed", failed: true } });
  assert.deepEqual(h.effects, ["failed-capture"]);
  assert.equal(h.restorePoints.size, 0);
  assert.equal(h.applied.length, 0);
  assert.equal(h.destination.size, 0);
  assert.equal(h.logs.length, 1);
  assert.equal(h.observed.reports.length, 1);
});

test("disabled assistant telemetry still records the existing tool incident once", async () => {
  const h = await pullObservationFixture({}, { disabled: true });
  h.deps.publishContentApplyPort.applyReport = async () => { h.effects.push("failed-apply"); throw new Error("private-apply-canary"); };
  const result = await executePull({ h });
  assert.equal(result.status, "failed", JSON.stringify(result));
  assert.deepEqual(h.effects, ["capture", "failed-apply"]);
  assert.equal(h.logs.length, 1);
  assert.deepEqual(h.observed.imports(), []);
  assert.deepEqual(h.observed.reports, []);
  assert.equal(h.destination.size, 0);
});

for (const failure of [new Error("private-thrown-canary"), { diagnostic: "private-thrown-canary" }]) {
  test(`the assistant hook rethrows the original ${failure instanceof Error ? "Error" : "non-Error"} value without reporting it itself`, async () => {
    const h = await pullObservationFixture();
    h.deps.publishContentApplyPort.applyReport = async () => { throw failure; };
    const handler = h.registrations.find(entry => entry.descriptor.id === EXECUTE)!.handler;
    await assert.rejects(() => handler(context({ bundleId: h.bundleId }), { emitSurface: async surface => {
      answerPull({ h, surface, decision: "confirm" });
    } }), error => { assert.equal(error, failure); return true; });
    assert.deepEqual(h.observed.imports().map(entry => entry.ends), [[{ outcome: "failed", failed: true }]]);
    assert.deepEqual(h.originals, []);
    assert.deepEqual(h.logs, []);
    assert.deepEqual(h.observed.reports, []);
    assert.equal(h.restorePoints.size, 1);
  });
}

for (const broken of ["start", "end"] as const) {
  for (const failApply of [false, true]) test(`assistant import telemetry ${broken} failure preserves ${failApply ? "the original incident" : "success"} without repeating work`, async () => {
    const h = await pullObservationFixture({}, { broken }), failure = new Error("private-apply-canary");
    if (failApply) h.deps.publishContentApplyPort.applyReport = async () => { h.effects.push("failed-apply"); throw failure; };
    const result = await executePull({ h });
    assert.equal(result.status, failApply ? "failed" : "completed", JSON.stringify(result));
    assert.deepEqual(h.effects, failApply ? ["capture", "failed-apply"] : ["capture", "apply"]);
    assert.equal(h.restorePoints.size, 1);
    assert.equal(h.observed.imports().length, 1);
    assert.deepEqual(h.observed.imports()[0]!.ends, broken === "start" ? [] : [{ outcome: failApply ? "failed" : "completed", failed: failApply }]);
    assert.equal(h.originals.length, Number(failApply));
    if (failApply) {
      assert.ok(h.originals[0] instanceof Error);
      assert.equal(h.originals[0].name, "ToolExecutionFailure");
    }
    assert.equal(h.logs.length, Number(failApply));
    assert.equal(h.observed.reports.length, Number(failApply));
    assert.equal(h.destination.size, Number(!failApply));
  });
}
