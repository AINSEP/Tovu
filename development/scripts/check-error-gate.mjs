/**
 * Error gate. Runs the error rules over production source against the trusted base and retained head debt.
 *
 * The rules are owned by Jini (`scripts/eslint-rules/errors/`). The three files beside the other
 * rules in `development/eslint-rules/` are byte-identical copies; `check-error-rule-copies.mjs`
 * fails when one is edited here. This runner, its lists and its debt file are this repository's own.
 *
 * One precedence order: a sanctioned module is skipped by all three rules; a pure-parse refusal
 * satisfies rule 1 and rule 3's cause clause while rule 2 still reads its words; everything else
 * gets all three.
 *
 * Debt identity is file + rule; the value is a count, so moving lines never churns the list.
 * Usage: `node development/scripts/check-error-gate.mjs` (warn), `--strict` (exit 1 on a new or
 * worsened entry), `--list` (every entry with its lines), `--update` (rewrite the debt list; only for
 * a shrink or the first baseline), `--list --files a.ts,b.ts` (a job's own files, no ratchet).
 */
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import catchReadsError from '../eslint-rules/catch-reads-error.mjs';
import failureTextFromCatalog from '../eslint-rules/failure-text-from-catalog.mjs';
import noGenericFailureText from '../eslint-rules/no-generic-failure-text.mjs';
import { readGitFile, resolveCommit, snapshotChanges } from './error-gate-git.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const debtFile = 'development/scripts/error-gate-debt.json';
// Freeze the last reviewed main source for the WARN-to-strict rollout. CI records its exact
// excess over the checked-in floor, and a finding fixed on the base cannot borrow that allowance.
const bootstrapRef = 'aef796e33822781c633061400d7409f9f178ffb6';
const sourceGlob = '{apps,packages}/*/src/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}';
const excludedFiles = [
  '**/{__tests__,__mocks__,__fixtures__,__measurements__,test,tests,fixtures}/**',
  '**/*.{test,spec,typecheck,stories,story}.*', '**/*.d.{ts,mts,cts}', '**/{generated,__generated__}/**', '**/*.{generated,gen}.*',
  '**/*.bundle.{js,mjs,cjs}', '**/testing.{ts,tsx}',
];
/**
 * Where a caught value is meant to end up. The reporter, the logger and the reporting modules the
 * design names all live in Jini, so nothing here is sanctioned yet; the three reporter self-guards
 * in this repository stay on the debt list until step E4 removes them.
 */
export const sanctionedModules = [];
/**
 * Reviewed synchronous helpers with no I/O; a call to one keeps a `try` a pure parse. Added by
 * review. `module` is the path of the file that declares the helper (or the end of its import alias).
 * Not listed, on purpose: `readPickedFolders` and `redactAdminRunContextRef`. Both reach
 * `assertExistingAbsoluteDirectory`, which calls `existsSync` and `statSync`, so a catch around them
 * can hide a real filesystem failure.
 */
export const pureHelpers = [
  { name: 'resolveSitePath', module: '@jini-ai/observability/web-evidence/site-path-policy' },
  { name: 'isLoopbackHost', module: '@jini-ai/devops/local-dev' },
  { name: 'resolveBindHost', module: '@jini-ai/devops/local-dev' },
  { name: 'isLocalAdminUrl', module: 'apps/website/src/server/runtime/boot/local-owner-signin' },
  { name: 'isNonArrayRecord', module: '@jini-ai/core/records' },
];
const rules = { 'catch-reads-error': catchReadsError, 'no-generic-failure-text': noGenericFailureText, 'failure-text-from-catalog': failureTextFromCatalog };
const ruleNames = Object.keys(rules);

/** The ESLint flat config of the gate: only these rules, inline directives ignored. */
export function errorGateConfig(_required = {}, optional = {}) {
  const helpers = { pureHelpers: optional.pureHelpers ?? pureHelpers };
  return [{
    files: ['**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { errors: { rules } },
    rules: { 'errors/catch-reads-error': ['error', helpers], 'errors/no-generic-failure-text': 'error', 'errors/failure-text-from-catalog': ['error', helpers] },
  }];
}

function productionSource(file) {
  return path.matchesGlob(file, sourceGlob) && !excludedFiles.some(pattern => path.matchesGlob(file, pattern))
    && !sanctionedModules.includes(file);
}

function errorGateLinter() {
  return new ESLint({ cwd: root, overrideConfigFile: true, allowInlineConfig: false, errorOnUnmatchedPattern: false, overrideConfig: errorGateConfig() });
}

function errorRows(results) {
  const grouped = new Map();
  for (const result of results) {
    const file = path.relative(root, result.filePath).split(path.sep).join('/');
    for (const message of result.messages) {
      const rule = message.ruleId?.replace(/^errors\//, '');
      if (!ruleNames.includes(rule)) throw new Error(`ESLint failed on ${file}:${message.line ?? '?'}: ${message.message}`);
      const key = debtKey({ file, rule });
      const entry = grouped.get(key) ?? { file, rule, value: 0, lines: [] };
      entry.value += 1;
      entry.lines.push(message.line);
      grouped.set(key, entry);
    }
  }
  return [...grouped.values()].sort((a, b) => a.file.localeCompare(b.file, 'en') || a.rule.localeCompare(b.rule, 'en'));
}

/** Every finding in production code, grouped by file + rule with a count and the lines. */
export async function findErrorGateViolations(_required = {}, { files: only } = {}) {
  const production = globSync(sourceGlob, { cwd: root, exclude: excludedFiles }).map(file => file.split(path.sep).join('/'))
    .filter(file => !sanctionedModules.includes(file));
  const files = only === undefined ? production : production.filter(file => only.includes(file));
  if (!files.length) throw new Error(only === undefined ? 'No production source files found for the error gate.' : `None of these is a production source file the gate covers: ${only.join(', ')}`);
  return errorRows(await errorGateLinter().lintFiles(files));
}

async function findingsAt({ commit, current }, _optional = {}) {
  const changes = snapshotChanges({ root, commit });
  const old = current.filter(row => !changes.has(row.file));
  const linter = errorGateLinter();
  for (const [file, status] of changes) {
    if (status === 'A' || !productionSource(file)) continue;
    const source = readGitFile({ root, commit, file });
    old.push(...errorRows(await linter.lintText(source, { filePath: file })));
  }
  return old;
}

const debtKey = ({ file, rule }) => `${file}\u0000${rule}`;
const indexDebt = rows => new Map(rows.map(row => [debtKey(row), row]));

/** Added / worsened / improved / stale entries of `current` relative to the allowed `debt`. */
export function compareErrorGateDebt({ debt, current }, _optional = {}) {
  const allowed = indexDebt(debt);
  const actual = indexDebt(current);
  const result = { added: [], worsened: [], improved: [], stale: [] };
  for (const [identity, violation] of actual) {
    const prior = allowed.get(identity);
    if (!prior) result.added.push(violation);
    else if (violation.value > prior.value) result.worsened.push({ prior, violation });
    else if (violation.value < prior.value) result.improved.push({ prior, violation });
  }
  for (const [identity, violation] of allowed) if (!actual.has(identity)) result.stale.push(violation);
  return result;
}

function validateDebt(rows) {
  if (!Array.isArray(rows) || !rows.every(row => row && typeof row.file === 'string' && ruleNames.includes(row.rule)
    && Number.isSafeInteger(row.value) && row.value > 0) || indexDebt(rows).size !== rows.length) {
    throw new Error('Invalid error-gate debt: use unique file/rule rows with positive integer counts.');
  }
}

function allowances({ debt, baseDebt, baseFindings, bootstrapFindings }) {
  const allowed = indexDebt(debt);
  const base = indexDebt(baseDebt);
  const actual = indexDebt(baseFindings);
  for (const row of bootstrapFindings) {
    const key = debtKey(row);
    const retained = allowed.get(key)?.value ?? 0;
    // An explicit floor reduction wins over the rollout allowance.
    if (retained < (base.get(key)?.value ?? 0)) continue;
    const value = Math.min(row.value, actual.get(key)?.value ?? 0);
    if (value > retained) allowed.set(key, { ...row, value });
  }
  return [...allowed.values()];
}

export function evaluateErrorGate({ baseDebt, headDebt, current, baseFindings, bootstrapFindings, bootstrapDebt = baseDebt }, _optional = {}) {
  validateDebt(baseDebt);
  validateDebt(headDebt);
  return {
    debtGrowth: compareErrorGateDebt({ debt: baseDebt, current: headDebt }),
    againstBase: compareErrorGateDebt({ debt: allowances({ debt: baseDebt, baseDebt, baseFindings, bootstrapFindings }), current }),
    againstHead: compareErrorGateDebt({ debt: allowances({ debt: headDebt, baseDebt, baseFindings, bootstrapFindings }), current }),
    bootstrapExcess: compareErrorGateDebt({ debt: bootstrapDebt, current: bootstrapFindings }),
  };
}

function countsFor({ rows }, _optional = {}) {
  const counts = Object.fromEntries(ruleNames.map(rule => [rule, 0]));
  for (const row of rows) counts[row.rule] += row.value;
  return counts;
}

function publishGate({ revisions, report, findings }, _optional = {}) {
  const countsByRule = Object.fromEntries(Object.entries(findings).map(([key, rows]) => [key, countsFor({ rows })]));
  const additions = Object.fromEntries(Object.entries(report).map(([name, { added, worsened }]) => [name, { added, worsened }]));
  const artifact = JSON.stringify({ revisions, countsByRule, ...additions }, null, 2);
  console.log(artifact);
  if (process.env.ERROR_GATE_REPORT) writeFileSync(process.env.ERROR_GATE_REPORT, `${artifact}\n`);
}

async function strictGate({ current, headDebt }, _optional = {}) {
  const head = resolveCommit({ root, ref: 'HEAD' });
  const requestedBase = process.env.ERROR_GATE_BASE_REF;
  const base = resolveCommit({ root, ref: requestedBase && !/^0+$/.test(requestedBase) ? requestedBase : 'HEAD^' });
  const bootstrap = resolveCommit({ root, ref: bootstrapRef });
  const debtAt = commit => JSON.parse(readGitFile({ root, commit, file: debtFile }));
  const baseDebt = debtAt(base);
  const bootstrapFindings = await findingsAt({ commit: bootstrap, current });
  const baseFindings = base === bootstrap ? bootstrapFindings : await findingsAt({ commit: base, current });
  const report = evaluateErrorGate({ baseDebt, headDebt, current, baseFindings, bootstrapFindings, bootstrapDebt: debtAt(bootstrap) });
  publishGate({ revisions: { head, pullRequestHead: process.env.ERROR_GATE_PR_HEAD || undefined, base, bootstrap }, report, findings: { head: current, base: baseFindings, bootstrap: bootstrapFindings } });
  return [report.debtGrowth, report.againstBase, report.againstHead].some(result => result.added.length || result.worsened.length) ? 1 : 0;
}

async function main(argv) {
  const only = argv.includes('--files') ? argv[argv.indexOf('--files') + 1]?.split(',') : undefined;
  const strict = argv.includes('--strict');
  if (strict && (argv.includes('--update') || only)) throw new Error('Strict comparisons require the full source and read-only debt.');
  const current = await findErrorGateViolations({}, only === undefined ? {} : { files: only });
  if (argv.includes('--list')) {
    for (const entry of current) console.log(`[${entry.rule}] ${entry.file} (${entry.value}; lines ${entry.lines.join(', ')})`);
    return 0;
  }
  const headDebt = JSON.parse(readFileSync(path.join(root, debtFile), 'utf8'));
  if (strict) return strictGate({ current, headDebt });
  const { added, worsened, improved, stale } = compareErrorGateDebt({ debt: headDebt, current });
  if (argv.includes('--update')) {
    if (process.env.CI || added.length || worsened.length) throw new Error('The debt update is local and shrink-only.');
    const stored = current.map(({ file, rule, value }) => ({ file, rule, value }));
    writeFileSync(path.join(root, debtFile), `${JSON.stringify(stored, null, 2)}\n`);
  }
  publishGate({ revisions: { head: resolveCommit({ root, ref: 'HEAD' }) }, findings: { head: current }, report: { againstHead: { added, worsened } } });
  if (improved.length || stale.length) console.log(`${improved.length + stale.length} entries improved or are gone.`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main(process.argv.slice(2));
