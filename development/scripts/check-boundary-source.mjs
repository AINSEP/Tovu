import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import ts from 'typescript';
import tseslint from 'typescript-eslint';
import disclosure from '../eslint-rules/no-caught-response-disclosure.mjs';
import detached from '../eslint-rules/observe-detached-callbacks.mjs';
import proof from '../eslint-rules/boundary-test-proof.mjs';
import { inspectBoundarySource } from './boundary-source.mjs';
import { validateBoundarySuppressions } from './boundary-results.mjs';
import { readGitFile, resolveCommit, snapshotChanges } from './error-gate-git.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const json = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const policy = json('./boundary-source-policy.json');
const debt = json('./boundary-source-debt.json');
const suites = new Set(Object.values(json('./boundary-scenarios.json')).flat().map(row => row.file));
const sourceGlob = 'apps/*/src/**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}';
const notProduction = /(?:^|\/)(?:__\w+__|test|tests|fixtures|generated)\/|\.(?:test|spec|typecheck|story|stories|generated|gen|bundle)\.|\.d\.[cm]?ts$/;
const production = file => path.matchesGlob(file, sourceGlob) && !notProduction.test(file);
const asyncSurfaces = /\/(?:runtime\/(?:boot|composition|lifecycle)|inbound\/assistant|desktop\/src\/(?:main|preload))\//;
const rules = { disclosure, detached, proof };
const config = rule => ({
  files: ['**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}'],
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
  plugins: { boundary: { rules } },
  rules: { [`boundary/${rule}`]: 'error' },
});
const linter = new Linter({ cwd: root });

function findingsFor({ file, messages }) {
  return messages.map(message => {
    if (message.fatal || !message.ruleId) throw new Error(`Boundary lint failed on ${file}:${message.line}: ${message.message}`);
    return { file, rule: message.ruleId, value: 1, lines: [message.line], detail: message.message };
  });
}

function syntaxFindings({ file, text }) {
  if (suites.has(file)) return findingsFor({ file, messages: linter.verify(text, [config('proof')], { filename: file, allowInlineConfig: false }) });
  const findings = inspectBoundarySource({ file, text, policy: policy[file] ?? {} });
  if (/\bcatch\b|\.then\s*\(/.test(text)) findings.push(...findingsFor({ file, messages: linter.verify(text, [config('disclosure')], { filename: file, allowInlineConfig: false }) }));
  if (asyncSurfaces.test(file)) findings.push(...findingsFor({ file, messages: linter.verify(text, [config('detached')], { filename: file, allowInlineConfig: false }) }));
  return findings;
}

function readRevision({ commit }, _optional = {}) {
  const changes = commit ? snapshotChanges({ root, commit }) : new Map();
  return {
    changes,
    read(file) {
      const status = changes.get(file);
      if (status === 'A') return undefined;
      if (status) return readGitFile({ root, commit, file });
      return readFileSync(path.resolve(root, file), 'utf8');
    },
  };
}

function syntaxAt({ revision, files, prior = [] }) {
  const chosen = revision.changes.size ? new Set(revision.changes.keys()) : new Set(files);
  const findings = prior.filter(row => !chosen.has(row.file));
  for (const file of chosen) {
    if (!production(file) && !suites.has(file)) continue;
    const text = revision.read(file);
    if (text !== undefined) findings.push(...syntaxFindings({ file, text }));
  }
  return findings;
}

function compilerOptions({ file }) {
  const configFile = path.join(root, file);
  const { config: raw, error } = ts.readConfigFile(configFile, ts.sys.readFile);
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  return ts.parseJsonConfigFileContent(raw, ts.sys, path.dirname(configFile)).options;
}

function auditedProgram({ configFile, files, revision }) {
  const options = compilerOptions({ file: configFile });
  const host = ts.createCompilerHost(options);
  const absolute = files.map(file => path.join(root, file));
  const previous = host.getSourceFile.bind(host);
  host.getSourceFile = (filename, languageVersion, onError, shouldCreateNewSourceFile) => {
    const file = path.relative(root, filename).split(path.sep).join('/');
    if (!revision.changes.has(file)) return previous(filename, languageVersion, onError, shouldCreateNewSourceFile);
    const text = revision.read(file);
    return text === undefined ? undefined : ts.createSourceFile(filename, text, languageVersion, true);
  };
  return ts.createProgram(absolute, options, host);
}

const typedProjects = {
  'tsconfig.json': [
    'apps/website/src/server/runtime/composition/serving-app.ts',
    'apps/website/src/server/runtime/boot/process-error-guards.ts',
    'apps/website/src/server/inbound/assistant/agent-daemon-server.ts',
    'apps/website/src/server/inbound/assistant/agent-daemon-scope-http.ts',
  ],
  'apps/desktop/tsconfig.main.json': [
    'apps/desktop/src/desktop-agent-express.ts',
    'apps/desktop/src/main/index.ts',
    // The composition modules split out of the entry keep its typed promise audit.
    'apps/desktop/src/main/boot/app-wide-ipc-wiring.ts',
    'apps/desktop/src/main/boot/owner-store-wiring.ts',
    'apps/desktop/src/main/boot/profile-storage.ts',
    'apps/desktop/src/main/boot/project-deps-wiring.ts',
    'apps/desktop/src/main/boot/routine-wiring.ts',
    'apps/desktop/src/main/boot/site-preview-wiring.ts',
    'apps/desktop/src/main/boot/site-serving-wiring.ts',
    'apps/desktop/src/main/boot/site-transport-wiring.ts',
    'apps/desktop/src/main/boot/storage-sheet-wiring.ts',
    'apps/desktop/src/main/updates/product-telemetry-wiring.ts',
    'apps/desktop/src/main/updates/updater-wiring.ts',
    'apps/desktop/src/main/windows/app-windows-wiring.ts',
    'apps/desktop/src/main/windows/own-server-menu-wiring.ts',
    'apps/desktop/src/main/windows/window-recovery.ts',
  ],
};

function typedFindings({ revision, desktop }, _optional = {}) {
  const projects = Object.entries(typedProjects).filter(([configFile]) => configFile.startsWith('apps/desktop/') === desktop);
  return projects.flatMap(([configFile, files]) => {
    const active = files.filter(file => revision.changes.get(file) !== 'A');
    const program = auditedProgram({ configFile, files: active, revision });
    const typedConfig = {
      ...config('detached'),
      languageOptions: { parser: tseslint.parser, parserOptions: { programs: [program], tsconfigRootDir: root } },
      plugins: { '@typescript-eslint': tseslint.plugin },
      rules: {
        '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: false }],
        '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false, properties: false, returns: false, variables: false, inheritedMethods: false } }],
      },
    };
    return active.flatMap(file => findingsFor({ file, messages: linter.verify(revision.read(file), [typedConfig], { filename: file, allowInlineConfig: false }) }));
  });
}

function byFileRule(rows) {
  const counts = new Map();
  for (const row of rows) {
    const key = `${row.file}:${row.rule}`;
    const entry = counts.get(key) ?? { ...row, value: 0, lines: [], details: [] };
    entry.value += row.value;
    entry.lines.push(...row.lines);
    entry.details.push(row.detail);
    counts.set(key, entry);
  }
  return counts;
}

function regressions({ current, base, baseline }) {
  return [...current.entries()].flatMap(([key, row]) => {
    const absolute = ['http-ownership', 'http-order', 'native-observability'].includes(row.rule);
    const allowed = absolute ? 0 : Math.min(base.get(key)?.value ?? 0, baseline.get(key)?.value ?? 0);
    return row.value > allowed ? [{ ...row, allowed }] : [];
  });
}

function run({ desktop }, _optional = {}) {
  for (const [file, entry] of Object.entries(policy)) {
    if (entry.native?.length && !entry.reason?.trim()) throw new Error(`Name the native adapter owner in ${file}`);
  }
  const head = resolveCommit({ root, ref: 'HEAD' });
  const requestedBase = process.env.ERROR_GATE_BASE_REF;
  const baseSha = resolveCommit({ root, ref: requestedBase && !/^0+$/.test(requestedBase) ? requestedBase : 'HEAD^' });
  const debtSha = resolveCommit({ root, ref: debt.snapshot });
  validateBoundarySuppressions({ today: new Date().toISOString().slice(0, 10), suppressions: [{ ...debt, file: 'boundary-source-debt.json', rule: 'historical-source-findings' }] });
  const files = [...new Set([...globSync(sourceGlob, { cwd: root }).filter(production), ...suites])];
  const headRevision = readRevision({});
  const headSyntax = desktop ? [] : syntaxAt({ revision: headRevision, files });
  const current = byFileRule([...headSyntax, ...typedFindings({ revision: headRevision, desktop })]);
  const findingsAt = commit => {
    const revision = readRevision({ commit });
    const syntax = desktop ? [] : syntaxAt({ revision, files, prior: headSyntax });
    return byFileRule([...syntax, ...typedFindings({ revision, desktop })]);
  };
  const baseline = findingsAt(debtSha);
  const base = baseSha === debtSha ? baseline : findingsAt(baseSha);
  const failing = regressions({ current, base, baseline });
  console.log(JSON.stringify({ head, base: baseSha, legacySnapshot: debtSha, findings: failing }, null, 2));
  return failing.length > 0 ? 1 : 0;
}

process.exitCode = run({ desktop: process.argv.includes('--desktop') });
