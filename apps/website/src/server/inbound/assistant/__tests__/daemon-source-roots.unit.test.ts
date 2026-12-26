import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { daemonStatements, daemonSource, daemonManifest, daemonInitializer, daemonFunction, daemonVariableStatement, statementsFor, evaluateDaemonExpression, evaluateDaemonStatements, withDaemonLifecycle } from './helpers/daemon-source.js';
import { daemonEntrySource } from './helpers/daemon-entry-source.js';
import { createInMemoryEventLog, createRunLifecycle } from '@jini-ai/daemon';

test('daemon attachment and catalog fixtures inspect the site factory while shutdown fixtures inspect the process entry', () => {
  const body = statementsFor('agent-daemon-scope-http.ts', 'createScopeApp');
  const calls = body.filter(ts.isExpressionStatement).map(statement => statement.expression).filter(ts.isCallExpression);
  assert.deepEqual(calls.map(call => call.expression.getText()), [
    'mountIntake', 'mountGuards', 'app.post', 'mountRunRoutes', 'mountDelegatedRoutes', 'mountSurfaceRoutes', 'app.use', 'app.use',
  ]);
  // The chat-session close route is mounted after the guards so it is never reachable unauthenticated.
  assert.equal(calls[2]!.arguments[0]!.getText(), '"/api/chat-session/close"');
  const [oversizedBody, closingResponder] = calls.slice(6);
  assert.deepEqual(oversizedBody!.arguments.map(argument => argument.getText()), ['respondToOversizedBody']);
  assert.deepEqual(closingResponder!.arguments.map(argument => argument.getText()), [
    'createClosingResponder({ reporter: required.reporter }, { surface: "api" })',
  ]);
  const rootCalls = daemonStatements.map(statement => statement.getText(statement.getSourceFile()));
  assert.ok(rootCalls.some(text => text.includes('createScopeApp(')));
  const opened = rootCalls.findIndex(text => text.includes('attachmentStore = await openScopeAttachments('));
  const mounted = rootCalls.findIndex(text => text.startsWith('mountScopeAttachments('));
  assert.ok(opened >= 0 && mounted > opened);
  assert.ok(daemonEntrySource.statements.some(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === 'exitDaemon'));
  assert.ok(!daemonStatements.some(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === 'exitDaemon'));
});

test('manifest reads foreign nodes with their own source and ignores nested decoys', async () => {
  const file = ts.createSourceFile('second.ts', `const foreignValue = "foreign";
function foreignFunction() { return "second file"; }
if (false) { const nestedValue = "decoy"; function nestedFunction() {} }`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  daemonManifest.set('second.ts', new Map([['<file>', [...file.statements]]]));
  try {
    assert.equal(evaluateDaemonExpression(daemonInitializer('foreignValue'), {}), 'foreign');
    assert.equal(evaluateDaemonExpression<() => string>(daemonFunction('foreignFunction'), {})(), 'second file');
    assert.equal(await evaluateDaemonStatements(statementsFor('second.ts', '<file>'), {}, 'foreignValue'), 'foreign');
    assert.throws(() => daemonInitializer('nestedValue'), /found 0/);
    assert.throws(() => daemonFunction('nestedFunction'), /found 0/);
    assert.throws(() => statementsFor('second.ts', 'missing'), /No manifest body/);
  } finally { daemonManifest.delete('second.ts'); }
});

test('manifest rejects duplicate names at lookup while unrelated lookups remain usable', () => {
  const file = ts.createSourceFile('duplicate.ts', `const onStarted = 1; function scopeConfiguration() {}`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  daemonManifest.set('duplicate.ts', new Map([['<file>', [...file.statements]]]));
  try {
    assert.ok(daemonInitializer('eventLog'));
    assert.throws(() => daemonInitializer('onStarted'), /found 2/);
    assert.throws(() => daemonFunction('scopeConfiguration'), /found 2/);
    assert.throws(() => daemonFunction('missingFunction'), /found 0/);
  } finally { daemonManifest.delete('duplicate.ts'); }
});

test('variable selection executes the named direct declaration and ignores nested lookalikes', async () => {
  const source = ts.createSourceFile('selected-variable.ts', `
function decoy() { const selected = "nested-function"; }
if (true) { const selected = "nested-block"; }
const other = "unrelated";
const first = "first-declarator", selected = "direct-value";
`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const statement = daemonVariableStatement(source.statements, 'selected');
  assert.equal(statement.getText(source), 'const first = "first-declarator", selected = "direct-value";');
  assert.equal(await evaluateDaemonStatements([statement], {}, 'selected'), 'direct-value');
});

test('variable selection refuses missing names and names present only in nested scopes', () => {
  const source = ts.createSourceFile('nested-variable.ts', `
const unrelated = "present";
if (true) { const nested = "not-direct"; }
`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  assert.throws(() => daemonVariableStatement(source.statements, 'nested'),
    { name: 'AssertionError', message: 'No direct variable statement nested' });
  assert.throws(() => daemonVariableStatement(source.statements, 'missing'),
    { name: 'AssertionError', message: 'No direct variable statement missing' });
});

test('initializer selection skips declarations without values and refuses nested-only values', () => {
  const source = ts.createSourceFile('selected-initializer.ts', `
let pending: string;
if (true) { const selected = "nested", nestedOnly = "not-direct"; }
const selected = "direct";
`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  assert.equal(evaluateDaemonExpression(daemonInitializer('selected', source.statements), {}), 'direct');
  assert.throws(() => daemonInitializer('pending', source.statements),
    { name: 'AssertionError', message: 'Expected one direct initializer for pending; found 0' });
  assert.throws(() => daemonInitializer('nestedOnly', source.statements),
    { name: 'AssertionError', message: 'Expected one direct initializer for nestedOnly; found 0' });
});

test('the fixture preserves a complete real lifecycle by identity', () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  assert.strictEqual(withDaemonLifecycle({ lifecycle }), lifecycle);
});
