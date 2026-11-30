import { writeFileSync } from "node:fs";
import path from "node:path";
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestError, TestResult } from "@playwright/test/reporter";
import { packagedDesktopStage, registryStages, type RegistryStage } from "./registry-journey-policy.js";
import { readPackagedBundleEvidence } from "./packaged-desktop-evidence.js";

interface RegistryTest {
  id: string;
  file: string;
  project: string;
  title: string;
  expectedStatus: string;
  attempts: string[];
}
interface RegistryReporterOptions { stage: string; root: string; output: string }

function excludedRegistryTest({ stage, entry }: { stage: RegistryStage; entry: RegistryTest }, _optional = {}) {
  return stage.allowedSkips?.some(({ file, title }) => entry.file === file && entry.title === title) ?? false;
}

function incompleteRegistryTest({ stage, entry }: { stage: RegistryStage; entry: RegistryTest }, _optional = {}) {
  const expected = excludedRegistryTest({ stage, entry }) ? "skipped" : "passed";
  return entry.expectedStatus !== expected || entry.attempts.length !== 1 || entry.attempts[0] !== expected;
}

function registryRequirementsPassed(
  { status, errors, tests, problems }: { status: string; errors: number; tests: RegistryTest[]; problems: unknown[][] }, _optional = {},
) {
  return status === "passed" && errors === 0 && tests.length > 0 && problems.every((entries) => entries.length === 0);
}

export function evaluateRegistryEvidence(
  { stage, tests, status, errors }: { stage: RegistryStage; tests: RegistryTest[]; status: string; errors: number }, _optional = {},
) {
  const missingFiles = stage.files.filter((file) => !tests.some((entry) => entry.file === file && !excludedRegistryTest({ stage, entry })));
  const missingTitles = stage.title && !tests.some((entry) => entry.title === stage.title) ? [stage.title] : [];
  const exclusions = stage.allowedSkips ?? [];
  const unreconciledExclusions = exclusions.filter(({ file, title }) => tests.filter((entry) => entry.file === file && entry.title === title).length !== 1);
  // A retry, expected failure or skipped body is useful diagnostic evidence, but cannot prove
  // that this registered journey completed successfully on this source state.
  const incompleteTests = tests.filter((entry) => incompleteRegistryTest({ stage, entry }));
  const unexpectedTests = tests.filter((entry) => !stage.files.includes(entry.file) || !stage.projects.includes(entry.project)
    || Boolean(stage.title && entry.title !== stage.title));
  const passed = registryRequirementsPassed({ status, errors, tests,
    problems: [missingFiles, missingTitles, incompleteTests, unexpectedTests, unreconciledExclusions] });
  return { stage: stage.id, passed, status, errors, missingFiles, missingTitles, incompleteTests, unexpectedTests,
    exclusions, unreconciledExclusions, tests };
}

/** Added to, rather than substituted for, the existing reporters: the web cleanup reporter must
 * still stop/delete isolated sites. Evidence deliberately omits error bodies, env and attachments. */
export default class RegistryJourneyReporter implements Reporter {
  private readonly stage: RegistryStage;
  private readonly tests = new Map<string, RegistryTest>();
  private errors = 0;

  constructor(private readonly options: RegistryReporterOptions, _optional = {}) {
    const stage = [...registryStages, packagedDesktopStage].find(({ id }) => id === options.stage);
    if (!stage) throw new Error("Registry evidence: choose a registered web, pages-pin, desktop or packaged-desktop stage.");
    this.stage = stage;
  }

  onBegin(_config: FullConfig, suite: Suite): void {
    for (const entry of suite.allTests()) {
      this.tests.set(entry.id, { id: entry.id, title: entry.title,
        file: path.relative(this.options.root, entry.location.file).split(path.sep).join("/"),
        project: entry.parent.project()?.name ?? "", expectedStatus: entry.expectedStatus, attempts: [] });
    }
  }

  onTestEnd(entry: TestCase, result: TestResult): void {
    const recorded = this.tests.get(entry.id);
    if (!recorded) { this.errors++; return; }
    recorded.expectedStatus = entry.expectedStatus;
    recorded.attempts.push(result.status);
  }

  onError(_error?: TestError): void { this.errors++; }

  onEnd(result: FullResult): void | { status: "failed" } {
    const evidence = evaluateRegistryEvidence({ stage: this.stage, tests: [...this.tests.values()],
      status: result.status, errors: this.errors });
    const bundle = this.stage.id === "packaged-desktop" ? readPackagedBundleEvidence({ output: this.options.output }) : undefined;
    const bundleProblem = this.stage.id === "packaged-desktop" && !bundle
      ? "Packaged registry has no valid bundle identity from global setup; confirm the downloaded Tovu.app was selected." : undefined;
    const certificate = { ...evidence, passed: evidence.passed && !bundleProblem,
      ...(bundle ? { bundle } : {}), ...(bundleProblem ? { bundleProblem } : {}) };
    writeFileSync(this.options.output, `${JSON.stringify(certificate, null, 2)}\n`, { mode: 0o600 });
    // Returning "passed" could override a failure reported by the site-cleanup reporter.
    if (!certificate.passed) return { status: "failed" };
  }
}

export function registryEvidenceReporter(
  { root }: { root: string }, { env = process.env }: { env?: NodeJS.ProcessEnv } = {},
): Array<[string, RegistryReporterOptions]> {
  const stage = env.TOVU_E2E_REGISTRY_STAGE;
  const output = env.TOVU_E2E_REGISTRY_EVIDENCE;
  if (!stage && !output) return [];
  if (!stage || !output) throw new Error("Registry evidence requires both TOVU_E2E_REGISTRY_STAGE and TOVU_E2E_REGISTRY_EVIDENCE.");
  return [[path.join(root, "development/e2e/support/registry-journey-reporter.ts"), { stage, root, output }]];
}

export function registryDiagnosticPaths(
  { resultsDir, reportDir }: { resultsDir: string; reportDir: string }, { env = process.env }: { env?: NodeJS.ProcessEnv } = {},
) {
  const artifacts = env.TOVU_E2E_REGISTRY_ARTIFACTS;
  // Each stage starts another Playwright run, which clears outputDir. Keep the earlier stage's
  // failure traces and HTML report available when the migrated Pages pin starts its own run.
  return artifacts ? { resultsDir: path.join(artifacts, "test-results"), reportDir: path.join(artifacts, "html-report") }
    : { resultsDir, reportDir };
}
