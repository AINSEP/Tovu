import assert from "node:assert/strict";
import test from "node:test";
import { publishFixture, publishViaHttp, publishViaTool, type PublishCase } from "./static-publish-observation.fixture.js";

/** Characterization of retained publishing: these tests add no operation or incident wrapper. */
const cases: readonly PublishCase[] = ["ready", "partial", "credential-refusal", "export-failure", "provider-failure"];
const failures = { "credential-refusal": "NO_CREDENTIALS_CONFIGURED", "export-failure": "EXPORT_FAILED", "provider-failure": "PROVIDER_ERROR" } as const;
type PublishResult = { ok?: boolean | "partial"; published?: boolean; reachable?: boolean; status?: string; code?: string; message?: string; url?: string };

function assertSuccessfulPublish({ result, mode, caller }: { result: PublishResult; mode: "ready" | "partial"; caller: "http" | "tool" }, _optional = {}) {
  if (caller === "http") assert.equal(result.ok, mode === "partial" ? "partial" : true);
  else {
    assert.equal(result.published, true);
    assert.equal(result.reachable, mode === "ready");
  }
  assert.equal(result.url, "https://publish.example.test");
  assert.equal(result.status, mode === "partial" ? "link-delayed" : "ready");
  if (mode === "partial") assert.match(result.message ?? "", /not confirmed reachable/);
}

function assertOutcome({ snapshot, mode, caller }: { snapshot: unknown; mode: PublishCase; caller: "http" | "tool" }, _optional = {}) {
  const job = snapshot as { status: string; result: PublishResult };
  const refused = mode !== "ready" && mode !== "partial";
  assert.equal(job.status, refused ? "errored" : "completed");
  assert.ok(job.result);
  if (refused) {
    assert.equal(caller === "http" ? job.result.ok : job.result.published, false);
    assert.equal(job.result.code, failures[mode]);
  } else {
    assertSuccessfulPublish({ result: job.result, mode, caller });
  }
  if (mode === "provider-failure") assert.match(job.result.message ?? "", /Provider refused/);
  assert.doesNotMatch(JSON.stringify(snapshot), /private-publish-token-canary/);
}

for (const caller of ["http", "tool"] as const) {
  test(`${caller} publish works with the site's server telemetry disabled`, { timeout: 5_000 }, async t => {
    const h = publishFixture({ t, mode: "ready" }, { disabled: true });
    const snapshot = await (caller === "http" ? publishViaHttp({ h }) : publishViaTool({ h }));
    assertOutcome({ snapshot, mode: "ready", caller });
    assert.deepEqual(h.calls, ["credential", "export", "publish"]);
    assert.deepEqual(h.observed.operations, []);
    assert.deepEqual(h.observed.reports, []);
    assert.deepEqual(h.logs, []);
  });

  for (const mode of cases) test(`${caller} publish preserves ${mode} with one named operation and no duplicate incident`, { timeout: 5_000 }, async t => {
    const h = publishFixture({ t, mode });
    const snapshot = await (caller === "http" ? publishViaHttp({ h }) : publishViaTool({ h }));
    assertOutcome({ snapshot, mode, caller });
    const publishes = h.observed.operations.filter(entry => entry.input.name === "site.publish");
    assert.equal(publishes.length, 1);
    assert.deepEqual(publishes[0]!.input, { name: "site.publish", attributes: { "publish.target": "fixture" } });
    assert.deepEqual(publishes[0]!.ends, [{ outcome: mode in failures ? failures[mode as keyof typeof failures] : "published", failed: mode in failures }]);
    assert.equal(publishes[0]!.parent, caller === "http" ? "http.route" : "tool.call");
    assert.deepEqual(h.calls, mode === "credential-refusal" ? ["credential"] : mode === "export-failure" ? ["credential", "export"] : ["credential", "export", "publish"]);
    assert.deepEqual(h.logs, []);
    assert.deepEqual(h.observed.reports, []);
    assert.doesNotMatch(JSON.stringify(h.observed.operations), /private-project-canary|private-publish-token-canary|private-export-content-canary/);
  });

  for (const broken of ["start", "end"] as const) {
    for (const mode of ["ready", "credential-refusal", "provider-failure"] as const) {
      test(`${caller} publish telemetry ${broken} failure preserves ${mode} and never repeats work`, { timeout: 5_000 }, async t => {
        const h = publishFixture({ t, mode }, { broken });
        const snapshot = await (caller === "http" ? publishViaHttp({ h }) : publishViaTool({ h }));
        assertOutcome({ snapshot, mode, caller });
        assert.deepEqual(h.calls, mode === "credential-refusal" ? ["credential"] : ["credential", "export", "publish"]);
        assert.equal(h.observed.operations.filter(entry => entry.input.name === "site.publish").length, 1);
        assert.deepEqual(h.logs, []);
        assert.deepEqual(h.observed.reports, []);
      });
    }
  }
}
