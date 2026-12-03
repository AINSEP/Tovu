import { createRecordingReporter, createFixedClock } from "@jini-ai/core/errors/testing";
import type { OperationTrackingOutcome } from "@jini-ai/core/contracts/observability";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { getExportRunSnapshot, startExportRun } from "../export-run-binding.js";
import type { ExportRunReportLike } from "@jini-ai/devops/deploy/site/export-run";
import { assertRecordedIncidentId, createComposedIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { importSpecifiers } from "../../../__tests__/support/import-specifiers.js";

function deps() {
  let calls = 0;
  return { exportOutputRootDir: "/tmp/b08-export", clock: { nowMs: () => Date.parse(++calls === 1 ? "2026-10-01T10:00:00.000Z" : "2026-10-01T10:01:00.000Z") } };
}
const report = (): ExportRunReportLike => ({ routes: { succeeded: ["/", "/about"], failed: [] }, assets: { succeeded: ["logo"], failed: [{ url: "/missing.png", reason: "404" }] }, skippedManifestEntries: [{ reason: "unsupported", detail: "private" }], unreferencedThemeFiles: ["unused.css"], droppedReferences: [{ page: "/", url: "/missing", attribute: "href", reason: "not-exported" }], basePath: "/docs", basePathRewriteWarning: "absolute URL retained" });

test("the export binding uses only erasable TypeScript syntax", async () => {
  const source = await readFile(new URL("../export-run-binding.ts", import.meta.url), "utf8");
  assert.doesNotThrow(() => stripTypeScriptTypes(source));
});

test("the export binding and incident fixture avoid Jini's private clock subpath", async () => {
  const sources = [
    "../export-run-binding.ts",
    "../../../server/__tests__/helpers/route-incident-reporter.ts",
  ];
  for (const file of sources) {
    const source = await readFile(new URL(file, import.meta.url), "utf8");
    assert.ok(!importSpecifiers({ source }).includes("@jini-ai/core/primitives/time"), file);
  }
});

test("a held export exposes running state, forwards exact options and reports an incomplete copy for asset failures", async () => {
  const d = deps();
  let resolve!: (value: ExportRunReportLike) => void;
  const held = new Promise<ExportRunReportLike>((done) => { resolve = done; });
  const calls: unknown[] = [];
  const running = startExportRun({ routeDeps: d, runExportSite: (options, _optional = {}) => { calls.push(options); return held; }, clean: false }, { basePath: "/docs" });
  try {
    assert.deepEqual(running, { status: "running", startedAtIso: "2026-10-01T10:00:00.000Z", finishedAtIso: null, outputDir: "/tmp/b08-export" });
    assert.deepEqual(getExportRunSnapshot(), running);
    assert.deepEqual(calls, [{ routeDeps: d, outputDir: "/tmp/b08-export", clean: false, basePath: "/docs" }]);
  } finally { resolve(report()); await setImmediate(); }
  assert.deepEqual(getExportRunSnapshot(), {
    status: "completed", startedAtIso: "2026-10-01T10:00:00.000Z", finishedAtIso: "2026-10-01T10:01:00.000Z", outputDir: "/tmp/b08-export", basePath: "/docs", ok: false,
    counts: { routesSucceeded: 2, routesFailed: 0, assetsSucceeded: 1, assetsFailed: 1 },
    failedRoutes: [], failedAssets: [{ url: "/missing.png", reason: "404" }], skippedManifestEntries: [{ reason: "unsupported", detail: "private" }], unreferencedThemeFiles: ["unused.css"], droppedReferences: [{ page: "/", url: "/missing", attribute: "href", reason: "not-exported" }], basePathRewriteWarning: "absolute URL retained",
  });
});

test("failed routes make a completed export incomplete and retain every failure detail", async () => {
  startExportRun({ routeDeps: deps(), runExportSite: async () => ({ ...report(), routes: { succeeded: [], failed: [{ path: "/article", kind: "post", reason: "render failed" }] } }), clean: true });
  await setImmediate();
  const snapshot = getExportRunSnapshot();
  assert.equal(snapshot.status, "completed");
  assert.equal(snapshot.ok, false);
  assert.deepEqual(snapshot.failedRoutes, [{ path: "/article", kind: "post", reason: "render failed" }]);
  assert.deepEqual(snapshot.counts, { routesSucceeded: 0, routesFailed: 1, assetsSucceeded: 1, assetsFailed: 1 });
});

test("a failed consent loader makes a download export incomplete and retains its actionable failure", async () => {
  startExportRun({ routeDeps: deps(), runExportSite: async () => ({ ...report(), assets: {
    succeeded: [], failed: [{ url: '/_consent/load.js', reason: 'GET /_consent/load.js -> 503' }],
  } }), clean: true });
  await setImmediate();
  const snapshot = getExportRunSnapshot();
  assert.equal(snapshot.status, 'completed');
  assert.equal(snapshot.ok, false, 'a page referencing an unavailable loader must not report a complete export');
  assert.deepEqual(snapshot.failedAssets, [{ url: '/_consent/load.js', reason: 'GET /_consent/load.js -> 503' }]);
});

for (const failure of [new Error("disk full"), "export refused"]) {
  test(`an accepted export failure (${typeof failure}) commits safe status and a matching failed operation`, async () => {
    // F6.2/F7.1/F7.5: each test creates and settles its own run, then tests recovery.
    const errorId = "ERR-0000-0000-0000-0001";
    const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: "2026-10-01T10:00:00.000Z" });
    const outcomes: OperationTrackingOutcome[] = [];
    const initial = startExportRun({ routeDeps: deps(), runExportSite: async () => { throw failure; }, clean: true }, {
      errors: { reporter, observability: { trackOperation: () => ({ run: fn => fn(), end: outcome => { outcomes.push(outcome); } }) } },
    });
    assert.equal(initial.status, "running");
    await setImmediate();
    assert.deepEqual(getExportRunSnapshot(), { status: "errored", startedAtIso: "2026-10-01T10:00:00.000Z", finishedAtIso: "2026-10-01T10:01:00.000Z", outputDir: "/tmp/b08-export", error: "The site export could not finish. Check the export output and try again. Reference " + errorId + ".", errorId });
    assert.equal(reports.length, 1);
    assert.equal(assertRecordedIncidentId({ report: reports[0] }), errorId);
    assert.deepEqual(outcomes.map(({ outcome, failed }) => ({ outcome, failed })), [{ outcome: "failed", failed: true }]);
    startExportRun({ routeDeps: deps(), runExportSite: async () => ({ routes: { succeeded: ["/"], failed: [] }, assets: { succeeded: [], failed: [] }, skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [] }), clean: true });
    await setImmediate();
    assert.deepEqual(getExportRunSnapshot(), { status: "completed", startedAtIso: "2026-10-01T10:00:00.000Z", finishedAtIso: "2026-10-01T10:01:00.000Z", outputDir: "/tmp/b08-export", ok: true, counts: { routesSucceeded: 1, routesFailed: 0, assetsSucceeded: 0, assetsFailed: 0 }, failedRoutes: [], failedAssets: [], skippedManifestEntries: [], unreferencedThemeFiles: [], droppedReferences: [] });
  });
}

test("separate accepted exports can report the same engine error independently", async () => {
  const failure = new Error("private repeated export failure");
  const incidents = createComposedIncidentReporter({ clock: createFixedClock({ iso: "2026-10-01T10:00:00.000Z" }) });
  const ids: string[] = [];
  for (const index of [0, 1]) {
    const initial = startExportRun({ routeDeps: deps(), runExportSite: async () => { throw failure; }, clean: true },
      { errors: incidents.errors });
    assert.equal(initial.status, "running");
    await setImmediate();
    assert.equal(incidents.reports.length, index + 1);
    const id = assertRecordedIncidentId({ report: incidents.reports[index] });
    ids.push(id);
    const snapshot = getExportRunSnapshot();
    assert.equal(snapshot.status, "errored");
    assert.equal(snapshot.errorId, id);
    assert.doesNotMatch(JSON.stringify(snapshot), /private repeated export failure/);
    assert.equal(incidents.forwarded[index]?.context?.operation, "site.export");
    assert.equal(incidents.forwarded[index]?.context?.attributes?.incidentId, id);
  }
  assert.notEqual(ids[0], ids[1]);
});
