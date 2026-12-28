/**
 * @file Every executable Agent Plugin tool is called with input the model wrote. Input that breaks the
 * tool's own schema (a missing field, a wrong type, an extra key, a non-object) is the caller's fault,
 * so each of those must come back as a validation refusal that says what to fix, and none may run the
 * plugin's module or fetch a token. Driven through the real registrar and executor.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { bootFixture } from './fixtures.js';

const TOOL = 'p_acme_office__read_rows';

for (const [label, input, refusal] of [
  ['a missing required field', { connectionRef: 'conn-1' }, /does not match its schema at .*Fix the input and retry/],
  ['a field of the wrong type', { connectionRef: 'conn-1', table: 5 }, /does not match its schema at .*Fix the input and retry/],
  ['an extra key', { connectionRef: 'conn-1', table: 'Leads', unexpected: true }, /Unknown input 'unexpected'\. Declared inputs: connectionRef/],
] as const) {
  test(`an executable plugin tool called with ${label} is a validation refusal saying what to fix, and runs nothing`, async () => {
    const fixture = await bootFixture();
    const result = await fixture.executor.execute({ toolId: TOOL, principal: { id: 'owner' }, run: { id: 'run' }, input });

    assert.equal(result.status, 'failed');
    assert.equal(result.errorKind, 'validation', `expected 'validation', got ${JSON.stringify(result)}`);
    assert.match(result.error ?? '', refusal);
    assert.deepEqual(fixture.calls, [], 'the plugin module must not run for input that breaks its schema');
    assert.deepEqual(fixture.tokenRequests, [], 'no connection token may be fetched for refused input');
  });
}

for (const [label, input] of [['a string', 'just text'], ['an array', [1, 2]], ['null', null]] as const) {
  test(`an executable plugin tool called with ${label} instead of an input object is a validation refusal`, async () => {
    const fixture = await bootFixture();
    const result = await fixture.executor.execute({ toolId: TOOL, principal: { id: 'owner' }, run: { id: 'run' }, input });

    assert.equal(result.status, 'failed');
    assert.equal(result.errorKind, 'validation', `expected 'validation', got ${JSON.stringify(result)}`);
    assert.deepEqual(fixture.calls, []);
  });
}
