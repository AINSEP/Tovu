import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { EXPORT_PATTERN, exportObservationFixture, type ExportCase } from "./export-observation.fixture.js";

type Harness = ReturnType<typeof exportObservationFixture>;
type Snapshot = { status: string; ok?: boolean; error?: string; failedRoutes?: unknown[]; failedAssets?: unknown[] };

async function trigger({ h, caller }: { h: Harness; caller: "http" | "tool" }, _optional = {}) {
  if (caller === "http") {
    const response = await h.http({ body: { clean: true, basePath: "/private-prefix-canary" } });
    assert.equal(response.status, 202, JSON.stringify(response.body));
    assert.equal((response.body as Snapshot).status, "running");
  } else {
    const response = await h.tool({ input: { clean: true, basePath: "/private-prefix-canary" } });
    assert.equal(response.status, "completed", JSON.stringify(response));
    assert.equal((response.output as Snapshot).status, "running");
  }
}

async function snapshot({ h, caller }: { h: Harness; caller: "http" | "tool" }, _optional = {}): Promise<Snapshot> {
  if (caller === "http") {
    const response = await h.http({ method: "GET" });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body as Snapshot;
  }
  const response = await h.tool({ toolId: "deployment_get_export_status" });
  assert.equal(response.status, "completed", JSON.stringify(response));
  return response.output as Snapshot;
}

function assertOutcome({ result, mode }: { result: Snapshot; mode: ExportCase }, _optional = {}) {
  assert.equal(result.status, mode === "throw" ? "errored" : "completed");
  if (mode === "throw") assert.equal(result.error, "Export fixture unavailable");
  else {
    assert.equal(result.ok, mode === "ready");
    assert.deepEqual(result.failedRoutes, mode === "route-failure" ? [{ path: "/private-route-canary", kind: "page", reason: "renderer returned 500" }] : []);
    assert.deepEqual(result.failedAssets, mode === "asset-failure" ? [{ url: "/private-asset-canary.css", reason: "asset returned 404" }] : []);
  }
}

function assertNoIncidents({ h }: { h: Harness }, _optional = {}) {
  assert.deepEqual(h.logs, []);
  assert.deepEqual(h.observed.reports, []);
  assert.doesNotMatch(JSON.stringify(h.observed.operations), /private-|outputDir|basePath/);
}

for (const caller of ["http", "tool"] as const) {
  for (const mode of ["ready", "route-failure", "asset-failure", "throw"] as const) {
    test(`${caller} export accepts once and preserves its eventual ${mode} status without a fabricated incident`, { timeout: 5_000 }, async t => {
      const h = exportObservationFixture({ t, mode }, { held: true });
      try {
        await trigger({ h, caller });
        await h.entered;
        assert.equal((await snapshot({ h, caller })).status, "running");
        assert.equal(h.calls.length, 1);
        assert.deepEqual(h.calls[0], { outputDir: h.root, clean: true, basePath: "/private-prefix-canary", scope: caller === "http" ? "http.route" : "tool.call" });
        assert.equal(h.observed.operations.length, 2, "trigger and running-status poll are separate completed boundary calls");
        for (const [index, entry] of h.observed.operations.entries()) assert.deepEqual(entry.ends,
          [{ outcome: "completed", failed: false, ...(caller === "http" ? { attributes: { "http.status_code": index === 0 ? 202 : 200 } } : {}) }]);
      } finally { h.release(); await h.settled; }
      assertOutcome({ result: await snapshot({ h, caller }), mode });
      assert.equal(h.calls.length, 1);
      assert.equal(h.observed.operations.length, 3);
      assertNoIncidents({ h });
    });
  }

  for (const broken of ["start", "end"] as const) {
    test(`${caller} export survives ${broken} telemetry failure without restarting its errored job`, { timeout: 5_000 }, async t => {
      const h = exportObservationFixture({ t, mode: "throw" }, { broken });
      await trigger({ h, caller });
      await h.settled;
      assertOutcome({ result: await snapshot({ h, caller }), mode: "throw" });
      assert.equal(h.calls.length, 1);
      assert.equal(h.observed.operations.length, 2);
      for (const entry of h.observed.operations) assert.equal(entry.ends.length, Number(broken === "end"));
      assertNoIncidents({ h });
    });
  }

  test(`${caller} export with telemetry disabled retains the incomplete-copy status`, { timeout: 5_000 }, async t => {
    const h = exportObservationFixture({ t, mode: "asset-failure" }, { disabled: true });
    await trigger({ h, caller });
    await h.settled;
    assertOutcome({ result: await snapshot({ h, caller }), mode: "asset-failure" });
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.observed.operations, []);
    assertNoIncidents({ h });
  });
}

test("HTTP and tool export triggers share the running slot and refuse overlap before another export", { timeout: 5_000 }, async t => {
  const h = exportObservationFixture({ t }, { held: true });
  try {
    await trigger({ h, caller: "tool" });
    const response = await h.http({ body: {} });
    assert.equal(response.status, 409, JSON.stringify(response.body));
    assert.equal((response.body as { run: Snapshot }).run.status, "running");
    assert.equal(h.calls.length, 1);
    const refusal = h.observed.operations.find(entry => entry.input.attributes?.["http.route"] === EXPORT_PATTERN);
    assert.deepEqual(refusal?.ends, [{ outcome: "refused", failed: false, attributes: { "http.status_code": 409 } }]);
    assertNoIncidents({ h });
  } finally { h.release(); await h.settled; }
  assertOutcome({ result: await snapshot({ h, caller: "http" }), mode: "ready" });
});

test("a synchronous diagnostic export exception reaches the single tool reporter rather than the background status channel", { timeout: 5_000 }, async t => {
  const h = exportObservationFixture({ t, mode: "throw" });
  const result = await h.tool({ toolId: "deployment_diagnose_static_export" });
  assert.equal(result.status, "failed", JSON.stringify(result));
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0]!.scope, "tool.call");
  assert.equal(existsSync(h.calls[0]!.outputDir), false, "diagnostics remove their real temporary directory before reporting");
  assert.equal(h.logs.length, 1);
  assert.equal(h.observed.reports.length, 1);
  assert.equal(h.observed.reports[0]!.context.operation, "tool.call");
  const errorId = h.observed.reports[0]!.context.attributes?.incidentId;
  assert.equal(typeof errorId, "string");
  assert.ok(result.error?.includes(String(errorId)));
  assert.ok(JSON.stringify(h.logs).includes(String(errorId)));
  assert.deepEqual(h.observed.operations[0]!.ends, [{ outcome: "failed", failed: true, attributes: { "tool.error_kind": "internal" } }]);
});
