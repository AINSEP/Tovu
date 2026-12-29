/**
 * Coverage-gap triage for `src/server/routes/**` — answers "is this file failing the coverage gate
 * because it's badly structured, or just because nobody wrote the test yet?" without a human (or an
 * agent) having to read the code and decide by hand.
 *
 * Cross-references two signals this repo already produces separately:
 *   - `check-route-coverage-diff.ts`'s per-file tier evaluation (`evaluateFileTiers`) against
 *     `LCOV_UNIT_PATH`/`LCOV_INTEGRATION_PATH` — same thresholds, same edge cases (0-branch files,
 *     missing records), reused rather than reimplemented so this can never silently drift from what
 *     the real gate enforces.
 *   - `check-src-complexity-drift.ts`'s live `findViolations()` — current ESLint `complexity` +
 *     `sonarjs/cognitive-complexity` scan of production source (9/9 for admin, 10/10 elsewhere). Live, not the frozen
 *     `src-complexity-debt.json` snapshot, so a file fixed for complexity earlier tonight doesn't
 *     misreport as still-complex.
 *
 * A file that fails either coverage tier gets one of two labels:
 *   - ARCHITECTURE_DEBT: also appears in the live complexity scan. The coverage gap is a downstream
 *     symptom — too many branches crammed into one function — not a missing-test problem. Route to
 *     a refactor pass; writing more tests here fights the structure instead of fixing it.
 *   - TEST_GAP: complexity is clean. Nothing about the code makes it hard to test; a test just
 *     doesn't exist yet for that path. Route straight to test-writing.
 *
 * A third, softer note: small files (branch count under 40) that land in TEST_GAP get a
 * `phantomTaxPlausible` flag — a prompt to check `DA:` hit counts before writing more tests, NOT a
 * claim that the remaining branches are unreachable.
 *
 * ## CORRECTED 2026-08-20 — the "2 injected phantom branches" claim this flag used to cite was FALSE
 *
 * This paragraph previously asserted that "the 2026-08-18 coverage audit found the esbuild
 * CJS-interop shim injects exactly 2 permanently-zero-hit branches into every file — making literal
 * 100% unreachable regardless of test quality," citing `route-coverage-lib.ts`'s header and a
 * 2026-08-18 coverage audit. Three independent checks on 2026-08-20:
 *
 *   1. `route-coverage-lib.ts`'s header says nothing of the kind. It documents an unrelated trap
 *      (node silently excluding `test-*` -named application files from its coverage report).
 *   2. No 2026-08-18 coverage audit exists in `ADS-memory/reports/`. The only two reports from that
 *      date are about connection-pool architecture and an mcp-ui client recheck.
 *   3. Measured directly against `development/coverage/lcov.info`: of 1265 files carrying branch
 *      data, **567 have ZERO unhit branches** — literal 100% branch coverage. If every file carried
 *      a 2-branch tax that number would be 0. Only 136 files have exactly 2 unhit branches, which is
 *      an ordinary point in the distribution (0 -> 567, 1 -> 147, 2 -> 136, 3 -> 72, ...), not a floor.
 *
 * Root cause of the false claim: this repo is ESM (`"type": "module"`, `module: "nodenext"`), so
 * esbuild emits no CJS-interop shim to inject those branches in the first place.
 *
 * **100% branch coverage is achievable here and is already achieved in 45% of measured files.** Do
 * not cite an unreachable ceiling as a reason to stop below it. The `DA:`-hit-count check the flag
 * still prompts for remains worthwhile for a different, documented reason: a zero-hit branch
 * reported on a line with no visible conditional is usually a REAL branch whose line number is
 * misattributed, not a tooling phantom — check whether the containing function has non-zero `DA:`
 * hits, and if it does, go find the actual conditional nearby and test it.
 *
 * This is a diagnostic report, not a gate — it always exits 0. `check-route-coverage-diff.ts`
 * already blocks CI on the raw numbers; this script only helps decide what to do about a failure.
 *
 * Usage: npx tsx development/scripts/classify-coverage-gaps.ts
 * Env overrides (for validating against a scoped/synthetic lcov pair without touching the shared
 * `development/coverage/` files another process may be writing):
 *   CLASSIFY_UNIT_LCOV, CLASSIFY_INTEGRATION_LCOV
 */
import { pathToFileURL } from "node:url";
import type { FileTierEvaluation, FileCoverage } from "@jini-ai/devops/checks/coverage";
import {
  LCOV_INTEGRATION_PATH,
  LCOV_UNIT_PATH,
  loadRouteCoverage,
} from "./route-coverage-lib.js";
import { evaluateFileTiers } from "./check-route-coverage-diff.js";
import { findViolations } from "./check-src-complexity-drift.js";

const PHANTOM_TAX_BRANCH_CEILING = 40;

export type GapLabel = "ARCHITECTURE_DEBT" | "TEST_GAP";

export interface GapClassification {
  file: string;
  label: GapLabel;
  evaluation: FileTierEvaluation;
  complexityReasons: string[];
  phantomTaxPlausible: boolean;
}

/** Pure classification step, kept separate from the file-loading `main()` so it's testable without
 *  touching disk or running ESLint. */
export function classifyGaps(
  evaluations: readonly FileTierEvaluation[],
  complexityByFile: ReadonlyMap<string, string[]>,
  brfByFile: ReadonlyMap<string, number>
): GapClassification[] {
  const out: GapClassification[] = [];
  for (const evaluation of evaluations) {
    if (evaluation.ok) continue;
    const reasons = complexityByFile.get(evaluation.file) ?? [];
    const brf = brfByFile.get(evaluation.file) ?? 0;
    out.push({
      file: evaluation.file,
      label: reasons.length > 0 ? "ARCHITECTURE_DEBT" : "TEST_GAP",
      evaluation,
      complexityReasons: reasons,
      phantomTaxPlausible: reasons.length === 0 && brf > 0 && brf < PHANTOM_TAX_BRANCH_CEILING,
    });
  }
  return out;
}

function main(_required: Record<string, never> = {}, _options = {}): void {
  const unitPath = process.env.CLASSIFY_UNIT_LCOV ?? LCOV_UNIT_PATH;
  const integrationPath = process.env.CLASSIFY_INTEGRATION_LCOV ?? LCOV_INTEGRATION_PATH;

  const unitRecords = loadRouteCoverage({ lcovPath: unitPath });
  const integrationRecords = loadRouteCoverage({ lcovPath: integrationPath });
  const unitByFile = new Map(unitRecords.map((f) => [f.file, f]));
  const integrationByFile = new Map(integrationRecords.map((f) => [f.file, f]));
  const brfByFile = new Map<string, number>();
  for (const rec of [...unitRecords, ...integrationRecords]) {
    if (!brfByFile.has(rec.file)) brfByFile.set(rec.file, rec.brf);
  }

  console.log(`classify-coverage-gaps — running live production complexity scan...`);
  const violations = findViolations();
  const complexityByFile = new Map<string, string[]>();
  for (const v of violations) {
    const list = complexityByFile.get(v.file) ?? [];
    list.push(`[${v.rule}] ${v.function} at line ${v.line}: ${v.value}`);
    complexityByFile.set(v.file, list);
  }

  // Union with complexity-violation files, not just the two lcov files: a file with NO test at all
  // (never `require`/imported by any test run) never gets an lcov record on either tier, so it would
  // otherwise be invisible here — exactly the worst case (complex AND literally untested) this script
  // most needs to surface. `evaluateFileTiers` already treats "no record on either tier" as a real
  // failure (see check-route-coverage-diff.ts's header), so this just makes sure it gets evaluated.
  const allFiles = new Set<string>([...unitByFile.keys(), ...integrationByFile.keys(), ...complexityByFile.keys()]);
  const evaluations = [...allFiles].map((file) => evaluateFileTiers(file, unitByFile.get(file), integrationByFile.get(file)));

  const gaps = classifyGaps(evaluations, complexityByFile, brfByFile);
  const architectureDebt = gaps.filter((g) => g.label === "ARCHITECTURE_DEBT");
  const testGaps = gaps.filter((g) => g.label === "TEST_GAP");

  console.log(`\nclassify-coverage-gaps — ${gaps.length} file(s) below tier threshold, ${allFiles.size} scanned:\n`);

  const reportArchitectureDebt = createReportArchitectureDebt(architectureDebt);
  reportArchitectureDebt({});

  reportTestGaps({ testGaps });

  if (gaps.length === 0) {
    console.log(`nothing below threshold on either tier across ${allFiles.size} scanned file(s).`);
  }
}

function reportTestGaps({ testGaps }: { testGaps: GapClassification[] }, _options = {}): void {
  if (testGaps.length === 0) return;
  console.log(`TEST_GAP (${testGaps.length}) — clean complexity, write the missing test(s):`);
  for (const g of testGaps) {
    const tax = g.phantomTaxPlausible ? "  [small file — check DA hit counts before assuming this is a real gap]" : "";
    console.log(`  - ${g.file}: unit ${g.evaluation.unit.detail}, integration ${g.evaluation.integration.detail}${tax}`);
  }
  console.log("");
}

function createReportArchitectureDebt(architectureDebt: GapClassification[]) {
  return (_required: Record<string, never>, _options = {}): void => {
    if (architectureDebt.length > 0) {
      console.log(`ARCHITECTURE_DEBT (${architectureDebt.length}) — refactor before chasing coverage:`);
      for (const g of architectureDebt) {
        console.log(`  - ${g.file}: unit ${g.evaluation.unit.detail}, integration ${g.evaluation.integration.detail}`);
        for (const r of g.complexityReasons) console.log(`      ${r}`);
      }
      console.log("");
    }

  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
