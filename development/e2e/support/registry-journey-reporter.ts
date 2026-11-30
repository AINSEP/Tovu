import { writeFileSync } from "node:fs";
import path from "node:path";
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestError, TestResult } from "@playwright/test/reporter";
import { registryStages, type RegistryStage } from "./registry-journey-policy.js";

interface RegistryTest {
  id: string;
  file: string;
  project: string;
  title: string;
  expectedStatus: string;
  attempts: string[];
}
interface RegistryReporterOptions { stage: string; root: string; output: string }

export function evaluateRegistryEvidence(
  { stage, tests, status, errors }: { stage: RegistryStage; tests: RegistryTest[]; status: string; errors: number }, _optional = {},
) {
  const missingFiles = stage.files.filter((file) => !tests.some((entry) => entry.file === file));
  const missingTitles = stage.title && !tests.some((entry) => entry.title === stage.title) ? [stage.title] : [];
  // A retry, expected failure or skipped body is useful diagnostic evidence, but cannot prove
  // that this registered journey completed successfully on this source state.
  const incompleteTests = tests.filter((entry) => entry.expectedStatus !== "passed"
    || entry.attempts.length !== 1 || entry.attempts[0] !== "passed");
  const unexpectedTests = tests.filter((entry) => !stage.files.includes(entry.file) || !stage.projects.includes(entry.project)
    || Boolean(stage.title && entry.title !== stage.title));
  const passed = status === "passed" && errors === 0 && tests.length > 0
    && missingFiles.length === 0 && missingTitles.length === 0 && incompleteTests.length === 0 && unexpectedTests.length === 0;
  return { stage: stage.id, passed, status, errors, missingFiles, missingTitles, incompleteTests, unexpectedTests, tests };
}

/** Added to, rather than substituted for, the existing reporters: the web cleanup reporter must
 * still stop/delete isolated sites. Evidence deliberately omits error bodies, env and attachments. */
export default class RegistryJourneyReporter implements Reporter {
  private readonly stage: RegistryStage;
  private readonly tests = new Map<string, RegistryTest>();
  private errors = 0;

  constructor(private readonly options: RegistryReporterOptions, _optional = {}) {
    const stage = registryStages.find(({ id }) => id === options.stage);
    if (!stage) throw new Error("Registry evidence: choose a registered web, pages-pin or desktop stage.");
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
    writeFileSync(this.options.output, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
    // Returning "passed" could override a failure reported by the site-cleanup reporter.
    if (!evidence.passed) return { status: "failed" };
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
