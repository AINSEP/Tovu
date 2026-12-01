import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { listSourceFiles, scanRoot, scanSource } from '../check-hook-injection-lib.mjs';
import { runCli } from '../check-hook-injection.mjs';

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

test('parentheses and type assertions preserve nested React wrapper hook findings', () => {
  const src = `const Panel = (React.memo((React.forwardRef(((props, ref) => {
  useRemote(); return null;
}) as Render))) as Component);`;
  assert.deepEqual(scanSource('Panel.tsx', src), [
    { file: 'Panel.tsx', line: 2, component: 'Panel', hook: 'useRemote' },
  ]);
});

test('computed factories and empty wrappers do not hide a neighbouring component', () => {
  const src = `const Computed = wrappers['memo'](() => useFactory());
const Missing = memo();
export default function () { useAnonymous(); }
const Panel = ([useInjected]) => { useInjected(); return null; };`;
  assert.deepEqual(scanSource('Panel.tsx', src), [
    { file: 'Panel.tsx', line: 4, component: 'Panel', hook: 'useInjected' },
  ]);
});

test('nested component hooks belong only to that component, while ordinary closures belong to their owner', () => {
  const src = `function Outer() {
  const Inner = () => useInner();
  const helper = () => useLocal();
  return useOuter();
}`;
  assert.deepEqual(scanSource('Nested.tsx', src), [
    { file: 'Nested.tsx', line: 3, component: 'Outer', hook: 'useLocal' },
    { file: 'Nested.tsx', line: 4, component: 'Outer', hook: 'useOuter' },
    { file: 'Nested.tsx', line: 2, component: 'Inner', hook: 'useInner' },
  ]);
});

function makeRepo(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'hook-gate-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

test('a repository-root area scans nested production TSX, respecting include filters and excluded files', t => {
  const root = makeRepo({
    'Panel.tsx': 'function Panel() { useRoot(); }',
    'nested/Child.tsx': 'function Child() { useChild(); }',
    'Other.tsx': 'function Other() { useOther(); }',
    'Panel.test.tsx': 'function TestPanel() { useTest(); }',
    'Panel.stories.tsx': 'function StoryPanel() { useStory(); }',
    'Panel.ts': 'function PlainPanel() { usePlain(); }',
    '__tests__/Panel.tsx': 'function TestPanel() { useTest(); }',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scope = { areas: ['', 'absent'], include: /(?:^Panel|^nested\/)/ };
  assert.deepEqual(listSourceFiles(root, scope), ['Panel.tsx', 'nested/Child.tsx']);
  assert.deepEqual(scanRoot(root, scope), [
    { file: 'Panel.tsx', line: 1, component: 'Panel', hook: 'useRoot' },
    { file: 'nested/Child.tsx', line: 1, component: 'Child', hook: 'useChild' },
  ]);
});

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
