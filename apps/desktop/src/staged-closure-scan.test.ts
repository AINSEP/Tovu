import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createNodePackagingFilesystem } from '@jini-ai/devops/packaging/electron';
import { payloadClosureScan, websiteSharedBundleProblems } from './staged-closure-scan.ts';

test('payload closure scan covers all of dist except agent-plugin skill folders', () => {
  const dist = mkdtempSync(path.join(tmpdir(), 'tovu-closure-scan-'));
  try {
    const files = [
      'src/cli/main.js',
      'content/agent-plugins/google-workspace/tools/sheets.mjs',
      'content/agent-plugins/ui-ux-design/plugin.json',
      'content/agent-plugins/ui-ux-design/skills/shadcn-ui/SKILL.md',
      'content/agent-plugins/ui-ux-design/skills/shadcn-ui/examples/form-pattern.tsx',
      'content/themes/static/tovu-theme/skills/not-a-plugin.js',
    ];
    for (const file of files) {
      mkdirSync(path.dirname(path.join(dist, file)), { recursive: true });
      writeFileSync(path.join(dist, file), '');
    }
    const scan = payloadClosureScan({ dist }, { fs: createNodePackagingFilesystem({}) })
      .map(file => path.relative(dist, file).split(path.sep).join('/')).sort();
    assert.deepEqual(scan, [
      'content/agent-plugins/google-workspace/tools/sheets.mjs',
      'content/agent-plugins/ui-ux-design/plugin.json',
      'content/themes/static/tovu-theme/skills/not-a-plugin.js',
      'src/cli/main.js',
    ]);
  } finally { rmSync(dist, { recursive: true, force: true }); }
});

test('website shared audit reports scoped source comments in every supported script extension', t => {
  const website = mkdtempSync(path.join(tmpdir(), 'tovu-website-bundles-'));
  t.after(() => rmSync(website, { recursive: true, force: true }));
  const files = {
    'client.js': '// node_modules/@jini-ai/core/src/index.ts\nexport const x = 1;',
    'client.cjs': '  /* node_modules/@tovu/contracts/index.ts */\nexports.x = 1;',
    'client.mjs': '\n\t// ../../node_modules/@tovu/contracts/index.ts\nexport const x = 1;',
    'client.ts': '// node_modules\\@jini-ai\\core\\index.ts\nexport const x = 1;',
    'client.cts': '/* C:\\app\\node_modules\\@tovu\\contracts\\index.ts */\nexports.x = 1;',
    'client.mts': 'export const x = 1;\n  // node_modules/@jini-ai/core/index.ts',
  };
  for (const [file, source] of Object.entries(files)) writeFileSync(path.join(website, file), source);
  assert.deepEqual(websiteSharedBundleProblems({ website }, { fs: createNodePackagingFilesystem({}) }).sort(), [
    'website/client.cjs contains inlined @jini-ai or @tovu sources; stage these packages as externals.',
    'website/client.cts contains inlined @jini-ai or @tovu sources; stage these packages as externals.',
    'website/client.js contains inlined @jini-ai or @tovu sources; stage these packages as externals.',
    'website/client.mjs contains inlined @jini-ai or @tovu sources; stage these packages as externals.',
    'website/client.mts contains inlined @jini-ai or @tovu sources; stage these packages as externals.',
    'website/client.ts contains inlined @jini-ai or @tovu sources; stage these packages as externals.',
  ]);
});

test('website shared audit ignores externals, string literals, other scopes and nonscript files', t => {
  const website = mkdtempSync(path.join(tmpdir(), 'tovu-website-externals-'));
  t.after(() => rmSync(website, { recursive: true, force: true }));
  const files = {
    'external.js': "import { x } from '@jini-ai/core';\nexport { x };",
    'literal.js': 'const help = "// node_modules/@jini-ai/core/index.ts";',
    'other.js': '// node_modules/@jini-aix/core/index.ts\n// node_modules/@tovux/contracts/index.ts',
    'unscoped.cjs': '// node_modules/react/index.js\n// src/@jini-ai/core/index.ts',
    'next-line.mjs': '// unrelated comment\nconst location = "node_modules/@tovu/contracts/index.ts";',
    'metadata.json': '// node_modules/@jini-ai/core/index.ts',
    'bundle.js.map': '// node_modules/@tovu/contracts/index.ts',
  };
  for (const [file, source] of Object.entries(files)) writeFileSync(path.join(website, file), source);
  assert.deepEqual(websiteSharedBundleProblems({ website }, { fs: createNodePackagingFilesystem({}) }), []);
  writeFileSync(path.join(website, 'external.js'), '// node_modules/@jini-ai/core/index.ts');
  assert.deepEqual(websiteSharedBundleProblems({ website }, { fs: createNodePackagingFilesystem({}) }), [
    'website/external.js contains inlined @jini-ai or @tovu sources; stage these packages as externals.',
  ]);
});
