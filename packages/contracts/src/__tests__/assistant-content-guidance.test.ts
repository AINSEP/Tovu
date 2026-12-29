import assert from 'node:assert/strict';
import test from 'node:test';
import { ASSISTANT_HOUSE_RULES } from '../assistant-content-guidance.js';

test('the shared assistant prompt explains when to expect an approval card', () => {
  assert.match(ASSISTANT_HOUSE_RULES, /Only spending money, posting or publishing, sending, and deleting require an approval card\. Do not ask for approval in chat for other actions\./);
});
