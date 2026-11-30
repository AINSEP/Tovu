import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { FullConfig, Suite, TestCase, TestResult } from "@playwright/test/reporter";
import RegistryJourneyReporter, { evaluateRegistryEvidence, registryDiagnosticPaths, registryEvidenceReporter } from "../../e2e/support/registry-journey-reporter.js";
import { packagedDesktopStage, registryStages, type RegistryStage } from "../../e2e/support/registry-journey-policy.js";

const stage: RegistryStage = {
  id: "web", config: "development/playwright.journeys.config.ts", projects: ["chromium"],
  files: ["development/e2e/journeys/pages.journey.ts"],
};
const row = (overrides: Record<string, unknown>, _optional = {}) => ({
  id: "page-1", file: stage.files[0], project: "chromium", title: "publish a page",
  expectedStatus: "passed", attempts: ["passed"], ...overrides,
});

test("registry evidence requires a passing execution in every selected file", () => {
  assert.equal(evaluateRegistryEvidence({ stage, tests: [row({})], status: "passed", errors: 0 }).passed, true);
  const missing = evaluateRegistryEvidence({ stage, tests: [], status: "passed", errors: 0 });
  assert.equal(missing.passed, false);
  assert.deepEqual(missing.missingFiles, stage.files);
  const incomplete = { ...stage, files: [...stage.files, "development/e2e/journeys/posts.journey.ts"] };
  assert.deepEqual(evaluateRegistryEvidence({ stage: incomplete, tests: [row({})], status: "passed", errors: 0 }).missingFiles,
    ["development/e2e/journeys/posts.journey.ts"]);
});

test("skips, unstarted tests, expected failures, retries and interrupted attempts cannot certify a journey", () => {
  const cases = [row({ attempts: ["skipped"] }), row({ attempts: [] }), row({ attempts: ["failed"] }),
    row({ attempts: ["timedOut"] }), row({ attempts: ["interrupted"] }),
    row({ expectedStatus: "failed", attempts: ["failed"] }), row({ attempts: ["failed", "passed"] })];
  for (const result of cases) {
    const evidence = evaluateRegistryEvidence({ stage, tests: [result], status: "passed", errors: 0 });
    assert.equal(evidence.passed, false, JSON.stringify(result));
    assert.deepEqual(evidence.incompleteTests, [result]);
  }
});

test("global setup errors, timeouts and interruption fail even when individual tests passed", () => {
  for (const status of ["failed", "timedout", "interrupted"]) {
    assert.equal(evaluateRegistryEvidence({ stage, tests: [row({})], status, errors: 0 }).passed, false);
  }
  assert.equal(evaluateRegistryEvidence({ stage, tests: [row({})], status: "passed", errors: 1 }).passed, false);
});

test("unexpected files and real-service projects cannot certify the offline registry", () => {
  for (const unexpected of [row({ file: "development/e2e/journeys/unregistered.journey.ts" }), row({ project: "real-service" })]) {
    const evidence = evaluateRegistryEvidence({ stage, tests: [row({}), unexpected], status: "passed", errors: 0 });
    assert.equal(evidence.passed, false);
    assert.deepEqual(evidence.unexpectedTests, [unexpected]);
  }
});

test("a similarly named Pages test cannot replace the deleted spec's exact successor", () => {
  const pages = registryStages.find((candidate) => candidate.id === "pages-pin")!;
  const result = row({ file: pages.files[0], title: "some other page preview test" });
  const evidence = evaluateRegistryEvidence({ stage: pages, tests: [result], status: "passed", errors: 0 });
  assert.equal(evidence.passed, false);
  assert.deepEqual(evidence.missingTitles, [pages.title]);
  assert.equal(evaluateRegistryEvidence({ stage: pages, tests: [row({ file: pages.files[0], title: pages.title })],
    status: "passed", errors: 0 }).passed, true);
});

test("reporter persists portable per-test evidence, retains unstarted tests and omits raw error contents", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "tovu-registry-reporter-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, "evidence.json");
  const reporter = new RegistryJourneyReporter({ stage: "web", root, output });
  const selected = registryStages.find((candidate) => candidate.id === "web")!;
  const cases = selected.files.map((file, index) => ({ id: `case-${index}`, title: `journey ${index}`,
    location: { file: path.join(root, file) }, expectedStatus: "passed",
    parent: { project: () => ({ name: index === 3 ? "chromium-media" : "chromium" }) },
  } as unknown as TestCase));
  reporter.onBegin({} as FullConfig, { allTests: () => cases } as Suite);
  for (const candidate of cases.slice(1)) reporter.onTestEnd(candidate, { status: "passed" } as TestResult);
  reporter.onError({ message: "PRIVATE_CREDENTIAL_CANARY" });
  assert.deepEqual(reporter.onEnd({ status: "passed", duration: 1, startTime: new Date() }), { status: "failed" });
  const evidence = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(evidence.passed, false);
  assert.equal(evidence.errors, 1);
  assert.deepEqual(evidence.tests[0].attempts, []);
  assert.equal(evidence.tests[0].file, selected.files[0]);
  assert.ok(!readFileSync(output, "utf8").includes(root));
  assert.ok(!readFileSync(output, "utf8").includes("PRIVATE_CREDENTIAL_CANARY"));
});

test("a passing evidence reporter never overrides another reporter's cleanup failure", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "tovu-registry-reporter-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, "evidence.json");
  const reporter = new RegistryJourneyReporter({ stage: "pages-pin", root, output });
  const pages = registryStages.find((candidate) => candidate.id === "pages-pin")!;
  const candidate = { id: "page-pin", title: pages.title, location: { file: path.join(root, pages.files[0]) },
    expectedStatus: "passed", parent: { project: () => ({ name: "chromium" }) },
  } as unknown as TestCase;
  reporter.onBegin({} as FullConfig, { allTests: () => [candidate] } as Suite);
  reporter.onTestEnd(candidate, { status: "passed" } as TestResult);
  assert.equal(reporter.onEnd({ status: "passed", duration: 1, startTime: new Date() }), undefined);
  assert.equal(JSON.parse(readFileSync(output, "utf8")).passed, true);
});

test("evidence reporter is opt-in and refuses partial reporter configuration", () => {
  assert.deepEqual(registryEvidenceReporter({ root: "/checkout" }, { env: {} }), []);
  assert.throws(() => registryEvidenceReporter({ root: "/checkout" }, { env: { TOVU_E2E_REGISTRY_STAGE: "web" } }),
    /requires both TOVU_E2E_REGISTRY_STAGE and TOVU_E2E_REGISTRY_EVIDENCE/);
  const configured = registryEvidenceReporter({ root: "/checkout" }, {
    env: { TOVU_E2E_REGISTRY_STAGE: "web", TOVU_E2E_REGISTRY_EVIDENCE: "evidence.json" },
  });
  assert.deepEqual(configured, [[path.join("/checkout", "development/e2e/support/registry-journey-reporter.ts"),
    { stage: "web", root: "/checkout", output: "evidence.json" }]]);
});

test("registry stages retain separate diagnostics while ordinary journey output stays unchanged", () => {
  const defaults = { resultsDir: "ordinary-results", reportDir: "ordinary-report" };
  assert.deepEqual(registryDiagnosticPaths(defaults, { env: {} }), defaults);
  for (const stage of ["web", "pages-pin", "desktop"]) {
    const artifacts = path.join("registry-run", stage);
    assert.deepEqual(registryDiagnosticPaths(defaults, { env: { TOVU_E2E_REGISTRY_ARTIFACTS: artifacts } }),
      { resultsDir: path.join(artifacts, "test-results"), reportDir: path.join(artifacts, "html-report") });
  }
});

function packagedRows(_required: Record<string, never>, _optional = {}) {
  return [...packagedDesktopStage.files.map((file, index) => row({ file, id: `d-${index}`, project: "electron" })),
    ...packagedDesktopStage.allowedSkips!.map(({ file, title }, index) => row({ file, title, id: `source-${index}`,
      project: "electron", expectedStatus: "skipped", attempts: ["skipped"] }))];
}

test("packaged manifest accounts for exactly the two source-only D1 skips and still requires D1 execution", () => {
  const tests = packagedRows({});
  const evaluate = ({ rows }: { rows: typeof tests }, _optional = {}) =>
    evaluateRegistryEvidence({ stage: packagedDesktopStage, tests: rows, status: "passed", errors: 0 });
  assert.equal(packagedDesktopStage.allowedSkips!.length, 2);
  assert.equal(evaluate({ rows: tests }).passed, true);
  assert.equal(evaluate({ rows: tests.slice(0, -1) }).passed, false, "a missing source-only title must be reconciled");
  assert.equal(evaluate({ rows: [...tests, tests.at(-1)!] }).passed, false, "duplicate exclusions fail");
  assert.equal(evaluate({ rows: tests.slice(1) }).passed, false, "D1 must execute a release-safe body");
  for (const override of [{ title: "renamed source-only test" }, { file: packagedDesktopStage.files[1] },
    { attempts: [] }, { attempts: ["passed"] }, { attempts: ["skipped", "skipped"] }, { expectedStatus: "failed" }]) {
    const changed = tests.map((entry, index) => index === tests.length - 1 ? { ...entry, ...override } : entry);
    assert.equal(evaluate({ rows: changed }).passed, false, JSON.stringify(override));
  }
  const extraSkip = row({ file: packagedDesktopStage.files[1], project: "electron", attempts: ["skipped"] });
  assert.equal(evaluate({ rows: [...tests, extraSkip] }).passed, false);
  assert.equal(evaluateRegistryEvidence({ stage: registryStages[2], tests, status: "passed", errors: 0 }).passed, false);
});

const bundleIdentity = { format: "tovu-app-tree-sha256-v1", version: "0.1.13", bundleName: "Tovu.app",
  executable: "Contents/MacOS/Tovu", bundleSha256: "a".repeat(64), files: 3, bytes: 123 };

test("packaged reporter requires global setup bundle identity and includes explicit source-only exclusions", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "tovu-packaged-reporter-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, "packaged-desktop.json");
  const reporter = new RegistryJourneyReporter({ stage: "packaged-desktop", root, output });
  const rows = packagedRows({});
  const cases = rows.map((entry) => ({ ...entry, location: { file: path.join(root, entry.file) },
    parent: { project: () => ({ name: "electron" }) } } as unknown as TestCase));
  reporter.onBegin({} as FullConfig, { allTests: () => cases } as Suite);
  cases.forEach((entry, index) => reporter.onTestEnd(entry, { status: rows[index].attempts[0] } as TestResult));
  const result = { status: "passed" as const, duration: 1, startTime: new Date() };
  for (const invalid of [undefined, "{", "null", JSON.stringify({ version: "0.1.13" })]) {
    if (invalid !== undefined) writeFileSync(path.join(root, "packaged-bundle.json"), invalid);
    assert.deepEqual(reporter.onEnd(result), { status: "failed" });
    assert.equal(JSON.parse(readFileSync(output, "utf8")).passed, false);
  }
  writeFileSync(path.join(root, "packaged-bundle.json"), JSON.stringify({ ...bundleIdentity,
    privatePath: root, secret: "PRIVATE_BUNDLE_CANARY" }));
  assert.equal(reporter.onEnd(result), undefined);
  const evidence = JSON.parse(readFileSync(output, "utf8"));
  assert.deepEqual(evidence.bundle, bundleIdentity);
  assert.deepEqual(evidence.exclusions, packagedDesktopStage.allowedSkips);
  assert.equal(evidence.tests.filter((entry: { attempts: string[] }) => entry.attempts[0] === "skipped").length, 2);
  assert.equal(readFileSync(output, "utf8").includes(root), false);
  assert.equal(readFileSync(output, "utf8").includes("PRIVATE_BUNDLE_CANARY"), false);
});
