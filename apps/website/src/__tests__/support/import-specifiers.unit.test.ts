import assert from 'node:assert/strict';
import test from 'node:test';
import { importSpecifiers } from './import-specifiers.js';

test('import scanning accepts literal module loads but ignores computed and ordinary calls', () => {
  assert.deepEqual(importSpecifiers({ source: `
    require(); require(name); require('required');
    import(name); import('dynamic'); import(\`template\`);
    other('ordinary'); loader.require('member');
    // require('comment');
    const text = "import('string')";
  ` }), ['required', 'dynamic', 'template']);
});

test('import equals retains external literals and ignores namespace aliases and nonliteral references', () => {
  // Boundary scans must tolerate incomplete edits without treating a recovered AST as a dependency.
  assert.deepEqual(importSpecifiers({ source: `
    import Alias = Namespace.Member;
    import Computed = require(moduleName);
    import Missing = require();
    import Value = require('value');
    import type Shape = require('shape');
  ` }), ['value', 'shape']);
  assert.deepEqual(importSpecifiers({ source: `
    import Alias = Namespace.Member;
    import Value = require('value');
    import type Shape = require('shape');
  ` }, { runtimeOnly: true }), ['value']);
});

test('runtime scanning distinguishes empty, namespace, default and mixed bindings from erased types', () => {
  const source = `
    import Default from 'default'; import * as ns from 'namespace';
    import {} from 'empty-import'; import DefaultWithTypes, { type A } from 'default-with-types';
    import { type B } from 'type-import'; import { type C, value } from 'mixed-import';
    export {} from 'empty-export'; export * from 'star'; export * as ns from 'namespace-export';
    export { type D } from 'type-export'; export { type E, value } from 'mixed-export';
    export { local }; import 'side-effect';
  `;
  assert.deepEqual(importSpecifiers({ source }, { runtimeOnly: true }), [
    'default', 'namespace', 'empty-import', 'default-with-types', 'mixed-import',
    'empty-export', 'star', 'namespace-export', 'mixed-export', 'side-effect',
  ]);
  assert.deepEqual(importSpecifiers({ source }), [
    'default', 'namespace', 'empty-import', 'default-with-types', 'type-import', 'mixed-import',
    'empty-export', 'star', 'namespace-export', 'type-export', 'mixed-export', 'side-effect',
  ]);
});

test('incomplete static module declarations do not invent edges from nonliteral module expressions', () => {
  assert.deepEqual(importSpecifiers({ source: `
    import value from moduleName;
    export { value } from 42;
    import 'real-edge';
  ` }), ['real-edge']);
});
