import assert from "node:assert/strict";
import test from "node:test";
import { planHashOf, resolveActorClassIdentity } from "#src/contracts/core/gated-mutations/composition";
import { buildSiteContentImportHooks } from "../import-hooks.js";
import { buildPublishContentCatalog } from "../type-registry.js";
import { OWNER } from "./pull-tool-fixture.js";
import { pullObservationFixture } from "./pull-observation.fixture.js";

test("a verified refused plan stays refused when the shared apply port omits its report", async () => {
  const h = await pullObservationFixture();
  const record = await h.bundleRepo.findById({ workspaceId: h.deps.workspaceId, id: h.bundleId });
  assert.ok(record);
  await h.bundleRepo.save({ record: { ...record, artifactFormatVersion: 999 } });
  const hooks = buildSiteContentImportHooks({ workspaceId: h.deps.workspaceId, bundleId: h.bundleId, actorId: OWNER,
    actor: { id: OWNER, kind: "agent" }, clock: h.deps.clock, idGen: h.deps.idGen,
    publishContentDeps: { workspaceId: h.deps.workspaceId, clock: h.deps.clock, idGen: h.deps.idGen, ports: {} },
    catalog: { build: buildPublishContentCatalog }, planHashOf, resolveActorClassIdentity,
    bundleRepo: h.bundleRepo, baselineRepo: h.baselineRepo, blobStore: h.deps.blobStore,
    dbOps: h.deps.dbOps, restorePointsRepo: h.deps.restorePointsRepo, applyPort: h.deps.publishContentApplyPort,
  }, { observability: h.deps.observability });
  const verified = await hooks.computePlan();
  assert.equal(verified.details.refused, true);
  assert.deepEqual(h.observed.imports(), []);
  const result = await hooks.executeMutation(verified);
  assert.equal(result.report, undefined, "preserve the legacy apply port's omitted report");
  assert.equal(result.runId, "applied-run");
  assert.deepEqual(h.observed.imports(), [{ input: { name: "site.import" }, parent: undefined, ends: [{ outcome: "refused", failed: false }] }]);
  assert.equal(h.destination.size, 0);
  assert.deepEqual(h.effects, ["capture", "apply"]);
  assert.deepEqual(h.logs, []);
  assert.deepEqual(h.observed.reports, []);
});
