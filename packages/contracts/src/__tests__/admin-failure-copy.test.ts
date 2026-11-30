import assert from 'node:assert/strict';
import test from 'node:test';
import { ADMIN_FAILURE_VOCABULARY } from '../admin-failure-copy.js';

test('failure vocabulary supplies plain, nonempty singular and plural labels for every declared resource', () => {
  const nouns = ADMIN_FAILURE_VOCABULARY.nouns;
  assert.deepEqual(nouns['mcp-servers'], { singular: 'tool connection', plural: 'tool connections' });
  assert.deepEqual(nouns['external-mcp'], { singular: 'tool connection', plural: 'tool connections' });
  assert.deepEqual(nouns.auth, { singular: 'sign-in', plural: 'sign-in information' });
  assert.deepEqual(nouns.telemetry, { singular: 'diagnostic report', plural: 'diagnostic reports' });
  for (const [resource, labels] of Object.entries(nouns)) {
    assert.deepEqual(Object.keys(labels).sort(), ['plural', 'singular'], resource);
    for (const label of Object.values(labels)) {
      assert.notEqual(label.trim(), '', resource);
      assert.equal(label, label.trim(), resource);
      assert.doesNotMatch(label, /[<>{}\r\n]/, resource);
    }
  }
});

test('ambiguous content writes tell the owner to inspect history before repeating the operation', () => {
  const operations = ADMIN_FAILURE_VOCABULARY.operations;
  const cases = [
    ['POST import/execute', 'Execute content import', 'The content import result could not be confirmed.', 'repeating the import'],
    ['POST push/execute', 'Execute publishing push', 'The publishing push result could not be confirmed.', 'repeating the push'],
    ['POST backstop', 'Send manual publishing', 'The manual publishing result could not be confirmed.', 'sending again'],
    ['POST undo-backstop', 'Undo manual publishing', 'The manual publishing undo result could not be confirmed.', 'repeating the undo'],
  ] as const;
  for (const [operation, step, message, repeat] of cases) {
    assert.deepEqual(operations[operation], {
      message, step,
      action: `Content may already have changed. Check publishing and import history before ${repeat}. Copy details and report this problem.`,
    });
  }
  assert.deepEqual(operations['POST restore/execute'], {
    message: 'The restore result could not be confirmed.', step: 'Execute restore',
    action: 'Check recovery status before starting another restore. Copy details and report this problem.',
  });
});

test('every declared failure operation has a visible message, recovery action and named step', () => {
  const operations = ADMIN_FAILURE_VOCABULARY.operations;
  assert.equal(operations['POST restore/plan'].step, 'Prepare restore');
  for (const [operation, copy] of Object.entries(operations)) {
    assert.match(operation, /^POST [a-z-]+(?:\/(?:plan|confirm|execute))?$/);
    assert.deepEqual(Object.keys(copy).sort(), ['action', 'message', 'step'], operation);
    for (const value of Object.values(copy)) {
      assert.notEqual(value.trim(), '', operation);
      assert.doesNotMatch(value, /[<>{}\r\n]/, operation);
    }
    assert.match(copy.action, /Copy details and report this problem/, operation);
  }
});
