import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { registryStages, selectRegistryStages } from "../../e2e/support/registry-journey-policy.js";
import { runRegistryJourneys, type LaunchRegistryStage } from "../run-registry-journeys.js";

function workspace({ t }: { t: { after: (cleanup: () => void) => void } }, _optional = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "tovu-registry-runner-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("registry selection retains release-only offline journeys and the exact migrated Pages pin", () => {
  assert.deepEqual(selectRegistryStages({ target: "all" }).map(({ id }) => id), ["web", "pages-pin", "desktop"]);
  assert.deepEqual(selectRegistryStages({ target: "web" }).map(({ id }) => id), ["web", "pages-pin"]);
  assert.deepEqual(selectRegistryStages({ target: "desktop" }).map(({ id }) => id), ["desktop"]);
  const web = registryStages[0];
  assert.ok(web.files.includes("development/e2e/journeys/release-0113-ui.journey.ts"));
  assert.ok(web.files.includes("development/e2e/journeys/site-import.journey.ts"));
  assert.equal(registryStages[1].title, "[unrun-edit] HTML written in the editor is saved and rendered in the sandboxed preview");
  assert.throws(() => selectRegistryStages({ target: "--update-snapshots" }), /Choose all, web or desktop/);
});

test("runner isolates source-only offline stages and keeps the configured reporters", (t) => {
  const root = workspace({ t });
  const launches: Parameters<LaunchRegistryStage>[0][] = [];
  const launch: LaunchRegistryStage = (request) => {
    launches.push(request);
    const id = request.env.TOVU_E2E_REGISTRY_STAGE;
    writeFileSync(request.env.TOVU_E2E_REGISTRY_EVIDENCE!, JSON.stringify({ stage: id, passed: true }));
    return { status: 0, signal: null };
  };
  const env = { TOVU_E2E_REAL_SERVICES: "1", TOVU_E2E_ASSISTANT_AGENT: "codex-cli",
    TOVU_E2E_PACKAGED_APP: "private-app", TOVU_DESKTOP_E2E_APP: "private-app", TOVU_E2E_DESKTOP_APP: "private-app",
    TOVU_E2E_ISOLATED_JOURNEYS: "stale descriptor", TOVU_JOURNEY_PORT_BASE: "9400", GITHUB_SHA: "fixture-revision" };
  const summary = runRegistryJourneys({ root, target: "all", env }, { launch });
  assert.equal(summary.passed, true);
  assert.equal(launches.length, 3);
  for (const request of launches) {
    assert.equal(request.command, process.execPath);
    assert.equal(request.cwd, root);
    assert.equal(request.env.TOVU_E2E_REAL_SERVICES, "0");
    assert.equal(request.env.PLAYWRIGHT_FORCE_ASYNC_LOADER, "1");
    assert.equal(request.env.TOVU_JOURNEY_PORT_BASE, "9400");
    assert.equal(request.env.TOVU_E2E_REGISTRY_ARTIFACTS,
      path.join(path.dirname(request.env.TOVU_E2E_REGISTRY_EVIDENCE!), request.env.TOVU_E2E_REGISTRY_STAGE!));
    for (const key of Object.keys(env).filter((key) => (key.startsWith("TOVU_E2E_") && key !== "TOVU_E2E_REAL_SERVICES") || key === "TOVU_DESKTOP_E2E_APP")) {
      assert.equal(request.env[key], undefined, key);
    }
    assert.ok(request.args.includes("--retries=0"));
    assert.ok(request.args.includes("--forbid-only"));
    assert.ok(!request.args.some((arg) => /--reporter|--pass-with-no-tests|--update-snapshots/.test(arg)));
    const selected = registryStages.find(({ id }) => id === request.env.TOVU_E2E_REGISTRY_STAGE)!;
    const selectors = request.args.filter((arg) => arg.startsWith("(?:^|"));
    for (const file of selected.files) {
      assert.equal(selectors.filter((selector) => new RegExp(selector).test(`/checkout with spaces/${file}`)).length, 1);
      assert.equal(selectors.filter((selector) => new RegExp(selector).test(`C:\\checkout\\${file.replaceAll("/", "\\")}`)).length, 1);
      assert.equal(selectors.some((selector) => new RegExp(selector).test(`/checkout/not-${path.basename(file)}`)), false);
    }
  }
  const pages = launches[1].args;
  assert.equal(pages[pages.indexOf("--grep") + 1], registryStages[1].title!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$");
  assert.equal(env.TOVU_E2E_REAL_SERVICES, "1", "the caller's environment is unchanged");
  const persisted = JSON.parse(readFileSync(path.join(summary.outputDir, "summary.json"), "utf8"));
  assert.deepEqual(persisted.stages.map((entry: { stage: string }) => entry.stage), ["web", "pages-pin", "desktop"]);
  assert.equal(persisted.revision, "fixture-revision");
  assert.deepEqual(persisted.runtime, { node: process.version, platform: process.platform, arch: process.arch });
});

test("nonzero exit, signal, absent evidence and negative evidence all fail without losing later stages", (t) => {
  for (const failure of ["exit", "signal", "missing", "failed", "wrong-stage", "invalid", "spawn", "launch-error"]) {
    const root = workspace({ t });
    let calls = 0;
    const launch: LaunchRegistryStage = ({ env }) => {
      calls++;
      const first = calls === 1;
      return writeStageFixture({ env, failure: first ? failure : "none" });
    };
    const summary = runRegistryJourneys({ root, target: "web", env: {} }, { launch });
    assert.equal(summary.passed, false, failure);
    assert.equal(summary.stages[0].passed, false, failure);
    assert.equal(summary.stages[1].passed, true, failure);
    assert.equal(calls, 2, failure);
  }
});

function writeStageFixture({ env, failure }: { env: NodeJS.ProcessEnv; failure: string }, _optional = {}) {
  if (failure === "spawn") throw new Error("fixture process could not start");
  if (failure === "launch-error") return { status: null, signal: null, error: new Error("fixture launch failed") };
  const evidence = JSON.stringify({ stage: failure === "wrong-stage" ? "desktop" : env.TOVU_E2E_REGISTRY_STAGE,
    passed: failure !== "failed" });
  if (failure !== "missing") writeFileSync(env.TOVU_E2E_REGISTRY_EVIDENCE!, failure === "invalid" ? "{" : evidence);
  return { status: failure === "exit" ? 1 : 0, signal: failure === "signal" ? "SIGTERM" : null };
}

test("each invocation uses new evidence paths so an earlier green report cannot certify a later run", (t) => {
  const root = workspace({ t });
  const launch: LaunchRegistryStage = ({ env }) => {
    writeFileSync(env.TOVU_E2E_REGISTRY_EVIDENCE!, JSON.stringify({ stage: env.TOVU_E2E_REGISTRY_STAGE, passed: true }));
    return { status: 0, signal: null };
  };
  const prior = runRegistryJourneys({ root, target: "desktop", env: {} }, { launch });
  const next = runRegistryJourneys({ root, target: "desktop", env: {} }, { launch: () => ({ status: 0, signal: null }) });
  assert.notEqual(next.outputDir, prior.outputDir);
  assert.equal(prior.passed, true);
  assert.equal(next.passed, false);
});
