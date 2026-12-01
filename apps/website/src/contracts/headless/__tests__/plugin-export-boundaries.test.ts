import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function crossFamilyImports({ source }: { source: string }): string[] {
  const tree = ts.createSourceFile('tool-registrations.ts', source, ts.ScriptTarget.Latest, true);
  const crossFamily: string[] = [];
  for (const statement of tree.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
      && !statement.moduleSpecifier.text.startsWith('@jini-ai/')
      && statement.moduleSpecifier.text.includes('/agent-plugins/')) crossFamily.push(statement.moduleSpecifier.text);
  }
  return crossFamily;
}

test('listing installed plugin components depends on a shared host contract, not another plugin family', () => {
  const source = readFileSync(new URL('../../../features/plugin-runtime/tool-registrations.ts', import.meta.url), 'utf8');
  assert.deepEqual(crossFamilyImports({ source }), []);
});

test('the plugin-export boundary detects cross-family imports while allowing shared Jini and same-family imports', () => {
  assert.deepEqual(crossFamilyImports({ source: `
    import type { Host } from '@jini-ai/core/contracts/headless/agent-plugins/host';
    import { local } from './agent-plugins/helper.js';
    import type { Bad } from '../agent-plugins/contracts.js';
    import '../agent-plugins/effects.js';
    import { shared } from '../plugin-runtime/shared.js';
    export const example = '../agent-plugins/not-an-import.js';
    // import '../agent-plugins/comment.js';
  ` }), ['./agent-plugins/helper.js', '../agent-plugins/contracts.js', '../agent-plugins/effects.js']);
});
