import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Exercise the production check with forbidden fixtures as well as today's compliant source.
function crossFamilyImports({ source }: { source: string }, _optional = {}): string[] {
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

test('the plugin-family scanner detects both relative and aliased imports from the other family', () => {
  assert.deepEqual(crossFamilyImports({ source: `
    import { first } from '../agent-plugins/export-catalog.js';
    import type { Second } from '#src/features/agent-plugins/host';
    import { third } from '../../agent-plugins/runtime.js';
  ` }), ['../agent-plugins/export-catalog.js', '#src/features/agent-plugins/host', '../../agent-plugins/runtime.js']);
});

test('the plugin-family scanner admits Jini contracts and ignores unrelated imports and source examples', () => {
  assert.deepEqual(crossFamilyImports({ source: `
    import { shared } from '@jini-ai/core/contracts/agent-plugins/catalog';
    import { tools } from './tool-runtime.js';
    // import { ignored } from '../agent-plugins/forbidden.js';
    const example = "import { ignored } from '#src/features/agent-plugins/forbidden'";
    export { example };
  ` }, {}), []);
});
