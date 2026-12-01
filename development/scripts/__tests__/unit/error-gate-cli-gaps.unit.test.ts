import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from './cli-gap-fixture.js';

const script = 'development/scripts/check-error-gate.mjs';
const file = 'apps/website/src/fixture.ts';
type Message = { ruleId?: string | null; line?: number; message: string };
type Debt = { file: string; rule: string; value: number };

function gatePorts(
  { messages = [], debt = [], production = [file], selected = production }: {
    messages?: Message[]; debt?: Debt[]; production?: string[]; selected?: string[];
  }, _options = {},
) {
  return `
const eslint = await import('eslint');
await import('typescript-eslint');
fs.globSync = (pattern, options) => {
  assert.equal(pattern, '{apps,packages}/*/src/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}');
  assert.equal(options.cwd, repo); assert.equal(options.exclude.includes('**/*.{test,spec,typecheck,stories,story}.*'), true);
  return ${JSON.stringify(production)};
};
mock.module('eslint', { namedExports: { ...Object.fromEntries(Object.entries(eslint).filter(([name]) => name !== 'default' && name !== 'module.exports')), ESLint: class {
  constructor(options) {
    assert.equal(options.cwd, repo); assert.equal(options.overrideConfigFile, true);
    assert.equal(options.allowInlineConfig, false); assert.equal(options.errorOnUnmatchedPattern, false);
    assert.deepEqual(Object.keys(options.overrideConfig[0].rules).sort(),
      ['errors/catch-reads-error', 'errors/failure-text-from-catalog', 'errors/no-generic-failure-text']);
  }
  async lintFiles(files) {
    assert.deepEqual(files, ${JSON.stringify(selected)});
    return [{ filePath: path.join(repo, ${JSON.stringify(file)}), messages: ${JSON.stringify(messages)} }];
  }
} } });
const debtPath = path.join(repo, 'development/scripts/error-gate-debt.json');
const read = fs.readFileSync;
fs.readFileSync = (file, ...args) => file === debtPath ? ${JSON.stringify(JSON.stringify(debt))} : read(file, ...args);
fs.writeFileSync = (file, content) => {
  assert.equal(file, debtPath);
  console.log('DEBT-WRITE ' + JSON.stringify(content));
};
`;
}

test('error gate groups repeated findings by rule and sorts its list, respecting --files', (t) => {
  const result = runCli({ t, script, args: ['--list', '--files', file], preload: gatePorts({
    production: [file, 'apps/website/src/unselected.ts'], selected: [file], messages: [
      { ruleId: 'errors/no-generic-failure-text', line: 9, message: 'bad words' },
      { ruleId: 'errors/catch-reads-error', line: 3, message: 'unused error' },
      { ruleId: 'errors/catch-reads-error', line: 7, message: 'unused error' },
    ],
  }) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `[catch-reads-error] ${file} (2; lines 3, 7)\n[no-generic-failure-text] ${file} (1; lines 9)\n`);
});

for (const strict of [false, true]) {
  test(`error gate names new, worsened and shrinking debt with strict=${strict}`, (t) => {
    const result = runCli({ t, script, args: strict ? ['--strict'] : [], preload: gatePorts({
      debt: [{ file, rule: 'catch-reads-error', value: 1 }, { file, rule: 'failure-text-from-catalog', value: 3 },
        { file: 'gone.ts', rule: 'catch-reads-error', value: 1 }],
      messages: [
        { ruleId: 'errors/catch-reads-error', line: 1, message: 'unused' },
        { ruleId: 'errors/catch-reads-error', line: 2, message: 'unused' },
        { ruleId: 'errors/failure-text-from-catalog', line: 3, message: 'catalog' },
        { ruleId: 'errors/no-generic-failure-text', line: 4, message: 'generic' },
      ],
    }) });
    assert.equal(result.status, strict ? 1 : 0, result.stderr);
    assert.match(result.stdout, /New: \[no-generic-failure-text\].*\(1\)/);
    assert.match(result.stdout, /Worse: \[catch-reads-error\].*\(1 -> 2\)/);
    assert.match(result.stdout, /2 entries improved or are gone/);
    assert.match(result.stdout, /Error gate \(WARN mode\): 2 new or worse entries/);
  });
}

test('error gate serializes only file/rule/count when updating debt', (t) => {
  const result = runCli({ t, script, args: ['--update'], preload: gatePorts({ messages: [
    { ruleId: 'errors/catch-reads-error', line: 12, message: 'unused' },
  ] }) });
  assert.equal(result.status, 0, result.stderr);
  const written = result.stdout.split('\n').find(line => line.startsWith('DEBT-WRITE '));
  assert.equal(written, 'DEBT-WRITE ' + JSON.stringify(JSON.stringify([{ file, rule: 'catch-reads-error', value: 1 }], null, 2) + '\n'));
  assert.match(result.stdout, /Wrote 1 entries to development\/scripts\/error-gate-debt.json\./);
});

test('error gate passes unchanged debt and sums the actual findings', (t) => {
  const result = runCli({ t, script, args: ['--strict'], preload: gatePorts({
    debt: [{ file, rule: 'catch-reads-error', value: 1 }],
    messages: [{ ruleId: 'errors/catch-reads-error', line: 1, message: 'unused' }],
  }) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'Error gate passed: 1 findings in 1 file/rule entries.\n');
});

test('error gate excludes a sanctioned module before sending files to ESLint', (t) => {
  const other = 'apps/website/src/unsanctioned.ts';
  const result = runCli({ t, script, preload: gatePorts({ production: [file, other], selected: [other] }) + `
const entry = process.argv[1]; process.argv[1] = path.join(root, 'importer.mjs');
const { pathToFileURL } = await import('node:url');
const gate = await import(pathToFileURL(path.join(repo, 'development/scripts/check-error-gate.mjs')).href);
process.argv[1] = entry;
gate.sanctionedModules.push(${JSON.stringify(file)});
assert.deepEqual(await gate.findErrorGateViolations(), []);
console.log('VERIFIED sanctioned module excluded');
` });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'VERIFIED sanctioned module excluded\n');
});

for (const selected of [false, true]) {
  test(`error gate refuses an empty production selection with --files=${selected}`, (t) => {
    const result = runCli({ t, script, args: selected ? ['--files', 'README.md'] : [],
      preload: gatePorts({ production: selected ? [file] : [] }) });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.includes(selected
      ? 'None of these is a production source file the gate covers: README.md'
      : 'No production source files found for the error gate.'), true);
  });
}

for (const line of [17, undefined]) {
  test(`error gate fails closed on a parser/tool diagnostic at line ${line ?? '?'}`, (t) => {
    const result = runCli({ t, script, preload: gatePorts({ messages: [{ ruleId: null, line, message: 'fixture parser failed' }] }) });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.includes(`ESLint failed on ${file}:${line ?? '?'}: fixture parser failed`), true);
    assert.equal(result.stdout, '');
  });
}
