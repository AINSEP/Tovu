import { assertRecordedIncidentId } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { getExportRunSnapshot } from "../export-run-binding.js";
import type { ExportRunReportLike } from "@jini-ai/devops/deploy/site/export-run";
import { buildDeploymentsRegistrations, contributeDeploymentsTools, type DeploymentsToolDeps } from "../tool-registrations.js";
import { disableServerForms } from "#src/features/site-export/server-forms";
import { deploymentsDerivedRisk, pickExportSiteOptions } from "@jini-ai/devops/deploy/site/tool-registrations";

/** deployment_trigger_export's input contract and option forwarding, the Dockerfile conflict text
 *  for a missing file, and the contributor shape — through the registered handlers. */
const report = (): ExportRunReportLike => ({ routes: { succeeded: [], failed: [] }, assets: { succeeded: [], failed: [] }, skippedManifestEntries: [], droppedReferences: [], unreferencedThemeFiles: [] });
function deps(root: string, exportSiteBound: DeploymentsToolDeps["exportSiteBound"]): DeploymentsToolDeps {
  return { workspaceId: "ws-trigger", clock: { nowMs: () => 0 }, exportOutputRootDir: root, authorize: async () => ({ allowed: true, reason: "test-grant" }), exportSiteBound };
}
const ctx = (input: unknown) => ({ principal: { id: "admin-1", kind: "user" as const }, signal: new AbortController().signal, input });
async function settled(): Promise<void> {
  for (let i = 0; i < 200 && getExportRunSnapshot().status === "running"; i++) await setImmediate();
}

test("deployment_trigger_export treats absent input as no options and forwards clean/basePath only when given", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "tovu-trigger-export-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const seen: Array<Record<string, unknown>> = [];
  const tool = buildDeploymentsRegistrations(deps(root, async options => { seen.push({ ...options }); return report(); }), { disableServerForms }).find(r => r.descriptor.id === "deployment_trigger_export")!;
  await tool.handler(ctx(undefined) as never);
  await settled();
  await tool.handler(ctx({ clean: true, basePath: "/repo" }) as never);
  await settled();
  assert.equal(seen.length, 2);
  assert.deepEqual(Object.keys(seen[0]!).sort(), ["clean", "outputDir"]);
  assert.equal(seen[0]!.clean, false);
  assert.equal(seen[1]!.clean, true);
  assert.equal(seen[1]!.basePath, "/repo");
  assert.deepEqual(Object.keys(seen[1]!).sort(), ["basePath", "clean", "outputDir"]);
  assert.equal("routeDeps" in seen[1]!, false, "the narrow tool deps never reach exportSiteBound");
});

test("deployment_trigger_export refuses a non-object input before any permission check or export", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "tovu-trigger-export-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let authorized = 0;
  const d = { ...deps(root, async () => assert.fail("must not export")), authorize: async () => { authorized++; return { allowed: true, reason: "test-grant" }; } };
  const tool = buildDeploymentsRegistrations(d, { disableServerForms }).find(r => r.descriptor.id === "deployment_trigger_export")!;
  for (const input of ["clean", 7, null]) await assert.rejects(tool.handler(ctx(input) as never), { name: "ToolInputError", message: "input must be an object" });
  assert.equal(authorized, 0);
});

test("deployment_set_dockerfile's conflict names a missing file as absent, with its current etag", async t => {
  const originalCwd = process.cwd();
  const root = mkdtempSync(path.join(tmpdir(), "tovu-dockerfile-tool-"));
  process.chdir(root);
  t.after(() => { process.chdir(originalCwd); rmSync(root, { recursive: true, force: true }); });
  const tool = buildDeploymentsRegistrations(deps(root, async () => report()), { disableServerForms }).find(r => r.descriptor.id === "deployment_set_dockerfile")!;
  await assert.rejects(tool.handler(ctx({ contents: "FROM node:22\n", ifMatch: '"stale"' }) as never), (error: Error) => {
    assert.match(error.message, /\(the file does not exist\)/);
    assert.match(error.message, /ifMatch set to 'W\/"missing"'/);
    return true;
  });
});

test("contributeDeploymentsTools contributes the deployments registrations with their derived risk and the composed export ports", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "tovu-trigger-export-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const finished: unknown[] = [];
  const exported = report();
  const contributor = contributeDeploymentsTools({ disableServerForms: async ({ report: done }) => { finished.push(done); return done; } });
  assert.equal(contributor.domain, "deployments");
  assert.deepEqual(contributor.risk, new Map([...deploymentsDerivedRisk, ["deployment_get_publish_history", "none"]]));
  const built = contributor.build(deps(root, async () => exported));
  assert.deepEqual(built.map(r => r.descriptor.id), buildDeploymentsRegistrations(deps(root, async () => exported), { disableServerForms }).map(r => r.descriptor.id));
  await built.find(r => r.descriptor.id === "deployment_trigger_export")!.handler(ctx({}) as never);
  await settled();
  assert.deepEqual(finished, [exported], "the folder export passes through the port composition supplied");
});

test("pickExportSiteOptions omits an absent clean/basePath and never copies extra keys such as routeDeps", () => {
  assert.deepEqual(pickExportSiteOptions({ outputDir: "/out" }), { outputDir: "/out" });
  assert.equal("clean" in pickExportSiteOptions({ outputDir: "/out" }), false);
  assert.deepEqual(pickExportSiteOptions({ outputDir: "/out", clean: false, basePath: "/b" }), { outputDir: "/out", clean: false, basePath: "/b" });
  const withExtra = { outputDir: "/out", clean: true, routeDeps: { secret: 1 } };
  assert.deepEqual(pickExportSiteOptions(withExtra), { outputDir: "/out", clean: true });
});

test("deployment export tools share the accepted failure and its incident reference", async () => {
  const errorId = "ERR-0000-0000-0000-0001";
  const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: "2026-10-01T10:00:00.000Z" });
  const canary = "private-tool-export-filesystem-canary";
  const registrations = buildDeploymentsRegistrations({
    ...deps("/tmp/tovu-tool-export", async () => { throw new Error(canary); }),
    exportErrors: { reporter, observability: { trackOperation: () => ({ run: fn => fn(), end() {} }) } },
  }, { disableServerForms });
  const trigger = registrations.find(r => r.descriptor.id === "deployment_trigger_export")!;
  const poll = registrations.find(r => r.descriptor.id === "deployment_get_export_status")!;
  await trigger.handler(ctx(undefined) as never);
  await settled();
  const snapshot = await poll.handler(ctx(undefined) as never);
  assert.deepEqual(snapshot, getExportRunSnapshot());
  assert.equal(JSON.stringify(snapshot).includes(canary), false);
  assert.equal(reports.length, 1);
  const recordedId = assertRecordedIncidentId({ report: reports[0] });
  assert.equal((snapshot as { errorId?: string }).errorId, recordedId);
  assert.match(JSON.stringify(snapshot), new RegExp(`Reference ${recordedId}[.]`));
});
