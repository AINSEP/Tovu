import assert from 'node:assert/strict';
import test from 'node:test';
import { ASSISTANT_HOUSE_RULES } from '../assistant-content-guidance.js';

test('the shared assistant prompt explains when to expect an approval card', () => {
  assert.match(ASSISTANT_HOUSE_RULES, /Cards are for spending money, posting outside this site, sending, and deleting\. Publishing here needs no card\. For other actions, proceed without approval\./);
});
