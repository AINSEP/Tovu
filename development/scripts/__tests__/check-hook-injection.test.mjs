import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFileSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { scanSource } from '../check-hook-injection-lib.mjs';
import { buildEntries, compareEntries, summarize, runCli } from '../check-hook-injection.mjs';

const keys = findings => findings.map(f => `${f.component}::${f.hook}`);

test('a hook received as a prop defaulted to the real hook is not flagged', () => {
  const src = `export function Bar({ useFooHook = useFoo }) { const foo = useFooHook(); return <i>{foo}</i>; }`;
  assert.deepEqual(scanSource('Bar.tsx', src), []);
});

test('a hook received as a REQUIRED prop (no default) is not flagged: the caller injects it', () => {
  const src = "export function Bar({ useLocaleHook, label }: { useLocaleHook: () => string; label: string }) { return useLocaleHook() + label; }";
  assert.deepEqual(scanSource('Bar.tsx', src), []);
});

test('a hook destructured from the props parameter in the body is not flagged (required)', () => {
  const src = "export function AgentPlugins(props: P) { const { useAgentPluginsHook } = props; const c = useAgentPluginsHook(); return c; }";
  assert.deepEqual(scanSource('A.tsx', src), []);
});

test('an aliased hook prop is not flagged, in the parameter pattern or the body', () => {
  const body = "export function A(props: P) { const { useXHook: useY } = props; return useY(); }";
  const param = "export function B({ useXHook: useY }: P) { return useY(); }";
  assert.deepEqual(scanSource('A.tsx', body), []);
  assert.deepEqual(scanSource('B.tsx', param), []);
});

test('a body binding defaulted to the real hook is not counted as injection', () => {
  const src = "export function Alpha(props: P) { const { useXHook = useX } = props; return useXHook(); }";
  assert.deepEqual(keys(scanSource('A.tsx', src)), ['Alpha::useXHook']);
});

test('a real local custom-hook call is flagged even beside a destructured prop hook', () => {
  const src = "export function Alpha(props: P) { const { useXHook } = props; useXHook(); return useReal(); }";
  assert.deepEqual(keys(scanSource('A.tsx', src)), ['Alpha::useReal']);
});

test('a non-hook-named required prop does not exempt a direct hook call', () => {
  const src = "import { useFoo } from './foo';\nexport function Bar({ label }: { label: string }) { return useFoo() + label; }";
  assert.deepEqual(keys(scanSource('Bar.tsx', src)), ['Bar::useFoo']);
});

test('a direct imported custom hook call is flagged with file line, component and hook', () => {
  const src = `import { useFoo } from './foo';\nexport function Bar() {\n  const foo = useFoo();\n  return <i>{foo}</i>;\n}`;
  assert.deepEqual(scanSource('Bar.tsx', src), [{ file: 'Bar.tsx', line: 3, component: 'Bar', hook: 'useFoo' }]);
});

test('a same-file custom hook is flagged', () => {
  const src = `function useLocal() { return 1; }\nconst Bar = () => { const n = useLocal(); return <i>{n}</i>; };`;
  assert.deepEqual(keys(scanSource('Bar.tsx', src)), ['Bar::useLocal']);
});

test('useT and useAdminLocale are not exempt', () => {
  const src = `function Bar() { const t = useT(); const l = useAdminLocale(); return <i>{t('a')}{l}</i>; }`;
  assert.deepEqual(keys(scanSource('Bar.tsx', src)), ['Bar::useT', 'Bar::useAdminLocale']);
});

test('React built-in hooks are exempt', () => {
  const src = `function Bar() { const [a] = useState(0); useEffect(() => {}, []); const r = useRef(null); useMemo(() => 1, []); useCallback(() => 1, []); useContext(X); useId(); return <i>{a}</i>; }`;
  assert.deepEqual(scanSource('Bar.tsx', src), []);
});

test('memo and forwardRef wrapped components are flagged', () => {
  const src = `const Alpha = memo(function Alpha() { useFoo(); return null; });\nconst Beta = React.memo(forwardRef((props, ref) => { useBar(); return null; }));`;
  assert.deepEqual(keys(scanSource('W.tsx', src)), ['Alpha::useFoo', 'Beta::useBar']);
});

test('lowercase functions and custom hook definitions are not components', () => {
  const src = `function useOuter() { return useInner(); }\nfunction helper() { return useFoo(); }`;
  assert.deepEqual(scanSource('h.tsx', src), []);
});

function makeRepo(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'hook-gate-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

function run(root, args) {
  const out = [];
  const code = runCli(['--root', root, '--baseline', path.join(root, 'debt.json'), ...args], { out: l => out.push(l), err: l => out.push(l) });
  return { code, text: out.join('\n') };
}

const bar = n => `export function Bar() {\n${'  useFoo();\n'.repeat(n)}  return null;\n}`;

test('--update writes the baseline keyed by component and hook; tests and node_modules are skipped', () => {
  const root = makeRepo({ 'apps/a/src/Bar.tsx': bar(2), 'apps/a/src/__tests__/X.tsx': bar(1), 'apps/a/node_modules/m/Y.tsx': bar(1), 'apps/a/src/Z.test.tsx': bar(1) });
  try {
    assert.equal(run(root, ['--update']).code, 0);
    const baseline = JSON.parse(readFileSync(path.join(root, 'debt.json'), 'utf8'));
    assert.deepEqual(baseline.entries, { 'Bar::useFoo': { count: 2, files: ['apps/a/src/Bar.tsx'] } });
    assert.equal(run(root, []).code, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a moved file with the same component is no new debt', () => {
  const root = makeRepo({ 'apps/a/src/Bar.tsx': bar(1) });
  try {
    run(root, ['--update']);
    rmSync(path.join(root, 'apps/a/src/Bar.tsx'));
    mkdirSync(path.join(root, 'apps/a/src/moved'), { recursive: true });
    writeFileSync(path.join(root, 'apps/a/src/moved/Bar.tsx'), bar(1));
    assert.equal(run(root, []).code, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a higher count fails and names file:line, component, hook and the fix pattern', () => {
  const root = makeRepo({ 'apps/a/src/Bar.tsx': bar(1) });
  try {
    run(root, ['--update']);
    writeFileSync(path.join(root, 'apps/a/src/Bar.tsx'), bar(2));
    const { code, text } = run(root, []);
    assert.equal(code, 1);
    assert.match(text, /apps\/a\/src\/Bar\.tsx:2/);
    assert.match(text, /Bar/);
    assert.match(text, /useFoo/);
    assert.match(text, /function Bar\(\{ useFooHook \}: \{ useFooHook: typeof useFoo \}\)/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a new key fails', () => {
  const root = makeRepo({ 'apps/a/src/Bar.tsx': bar(1) });
  try {
    run(root, ['--update']);
    writeFileSync(path.join(root, 'apps/a/src/Baz.tsx'), bar(1).replace('Bar', 'Baz'));
    const { code, text } = run(root, []);
    assert.equal(code, 1);
    assert.match(text, /Baz::useFoo/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a shrunk baseline passes and suggests --update', () => {
  const root = makeRepo({ 'apps/a/src/Bar.tsx': bar(2) });
  try {
    run(root, ['--update']);
    writeFileSync(path.join(root, 'apps/a/src/Bar.tsx'), bar(1));
    const { code, text } = run(root, []);
    assert.equal(code, 0);
    assert.match(text, /--update/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a missing baseline is a loud error, not a pass', () => {
  const root = makeRepo({ 'apps/a/src/Bar.tsx': bar(1) });
  try {
    const { code, text } = run(root, []);
    assert.equal(code, 1);
    assert.match(text, /debt\.json/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const args of [['--root'], ['--baseline'], ['--unknown']]) {
  test(`CLI rejects invalid arguments before scanning: ${args[0]}`, () => {
    const errors = [];
    assert.equal(runCli(args, { out: () => assert.fail('invalid arguments must not print success'), err: line => errors.push(line) }), 1);
    assert.deepEqual(errors, [args[0] === '--unknown'
      ? 'hook-injection: unknown argument --unknown; use --update, --root <dir>, --baseline <file>'
      : `hook-injection: ${args[0]} needs a value`]);
  });
}

for (const baseline of ['null', '{}', '{"entries":7}']) {
  test(`CLI rejects a malformed baseline: ${baseline}`, () => {
    const root = makeRepo({ 'apps/a/src/Bar.tsx': bar(1), 'debt.json': baseline });
    try {
      const result = run(root, []);
      assert.equal(result.code, 1);
      assert.equal(result.text, `hook-injection: hook-injection baseline malformed: ${path.join(root, 'debt.json')} has no "entries" object`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('entries count repeated calls, sort keys and files, and keep a file only once', () => {
  const finding = { component: 'Bar', hook: 'useFoo', line: 2 };
  assert.deepEqual(buildEntries([
    { ...finding, file: 'apps/z/B.tsx' }, { ...finding, file: 'apps/a/A.tsx' },
    { ...finding, file: 'apps/z/B.tsx' },
    { component: 'Alpha', hook: 'useBar', file: 'apps/a/C.tsx', line: 1 },
  ]), {
    'Alpha::useBar': { count: 1, files: ['apps/a/C.tsx'] },
    'Bar::useFoo': { count: 3, files: ['apps/a/A.tsx', 'apps/z/B.tsx'] },
  });
  assert.deepEqual(Object.keys(buildEntries([
    { ...finding, file: 'z' }, { ...finding, component: 'Alpha', file: 'a' },
  ])), ['Alpha::useFoo', 'Bar::useFoo']);
});

test('comparison reports vanished debt and treats a new key as zero previous calls', () => {
  assert.deepEqual(compareEntries({ Gone: { count: 3 }, Same: { count: 2 } }, {
    New: { count: 1 }, Same: { count: 2 },
  }), { violations: [{ key: 'New', before: 0, now: 1 }], shrunk: ['Gone'] });
});

test('summary ranks totals before names and merges repeated hooks and areas', () => {
  assert.deepEqual(summarize([
    { file: 'apps/z/A.tsx', component: 'Z', hook: 'useZ' },
    { file: 'apps/b/C.tsx', component: 'C', hook: 'useB' },
    { file: 'apps/z/A.tsx', component: 'Z', hook: 'useZ' },
    { file: 'apps/a/B.tsx', component: 'B', hook: 'useA' },
  ], 2), ['hook-injection: 3 components, 4 direct custom-hook calls',
    'top hooks: useZ 2, useA 1, useB 1', 'top folders: apps/z 2, apps/a 1, apps/b 1']);
});

test('removing every call locks a lower baseline and a new violation prints its exact location', () => {
  const root = makeRepo({ 'apps/a/src/Bar.tsx': bar(1) });
  try {
    assert.equal(run(root, ['--update']).code, 0);
    writeFileSync(path.join(root, 'apps/a/src/Bar.tsx'), 'export function Bar() { return null; }');
    const shrunk = run(root, []);
    assert.equal(shrunk.code, 0);
    assert.match(shrunk.text, /debt shrank for 1 entries/);
    assert.equal(run(root, ['--update']).code, 0);
    writeFileSync(path.join(root, 'apps/a/src/Bar.tsx'), bar(1));
    const grown = run(root, []);
    assert.equal(grown.code, 1);
    assert.match(grown.text, /apps\/a\/src\/Bar\.tsx:2  Bar calls useFoo directly \(new\) \[Bar::useFoo\]/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('standalone and embedded CLIs use their own root, baseline and console defaults', t => {
  const root = makeRepo({ 'apps/a/src/Bar.tsx': bar(1),
    'development/hook-injection-debt.json': '{"entries":{"Bar::useFoo":{"count":1}}}' });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, 'development/scripts/check-hook-injection.mjs');
  mkdirSync(path.dirname(script), { recursive: true });
  for (const name of ['check-hook-injection.mjs', 'check-hook-injection-lib.mjs']) {
    copyFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), path.join(path.dirname(script), name));
  }
  // Reuse the runner's TypeScript installation; the copied CLI scans only this tiny fixture.
  const modules = fileURLToPath(new URL('../../../node_modules', import.meta.url));
  symlinkSync(modules, path.join(root, 'node_modules'), 'dir');
  for (const args of [[script], ['--input-type=module', '-e',
    `const {runCli} = await import(${JSON.stringify(pathToFileURL(script).href)}); process.exitCode = runCli([]);`]]) {
    const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, 'hook-injection: 1 components, 1 direct custom-hook calls\ntop hooks: useFoo 1\ntop folders: apps/a 1\nhook-injection: ok\n');
  }
});
