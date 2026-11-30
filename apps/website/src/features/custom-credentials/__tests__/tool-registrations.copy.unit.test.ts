import assert from 'node:assert/strict';
import test from 'node:test';
import { credentialOperationMessages } from '../tool-registrations.copy.js';

for (const [input, expected] of [
  [{ status: 'refused', replacing: false }, 'This key was refused for this purpose. Nothing was saved.'],
  [{ status: 'refused', replacing: true }, 'This key was refused for this purpose. Nothing was saved. The previous key was kept.'],
  [{ status: 'refused', replacing: false, keyHint: 'Use a read key.' }, 'This key was refused for this purpose. This card needs: Use a read key. Nothing was saved.'],
  [{ status: 'refused', replacing: true, keyHint: 'Use a read key.' }, 'This key was refused for this purpose. This card needs: Use a read key. Nothing was saved. The previous key was kept.'],
  [{ status: 'unavailable', replacing: false }, "The service couldn't be reached. Nothing was saved."],
  [{ status: 'unavailable', replacing: true }, "The service couldn't be reached. Nothing was saved. The previous key was kept."],
  [{ status: 'unavailable', replacing: false, keyHint: 'Use a read key.' }, "The service couldn't be reached. Nothing was saved."],
  [{ status: 'unavailable', replacing: true, keyHint: 'Use a read key.' }, "The service couldn't be reached. Nothing was saved. The previous key was kept."],
] as const) {
  test(`probe wording: ${input.status}, replacing=${input.replacing}, hint=${'keyHint' in input}`, () => {
    const messages = credentialOperationMessages();
    assert.ok(messages);
    assert.equal(messages.probeFailure(input), expected);
  });
}

test('an unavailable plugin key card directs the caller to the generic secure credential card', () => {
  const messages = credentialOperationMessages();
  assert.ok(messages);
  assert.equal(messages.missingPluginCard({ providerId: 'example-host' }),
    "No installed plugin declares a key card for 'example-host'. Use credential_save with kind api instead.");
});

test('a repository write refusal keeps its tool name and the caller-safe reason', () => {
  const messages = credentialOperationMessages();
  assert.ok(messages);
  assert.equal(messages.writeFailure({ message: 'The branch moved. Review a new plan.' }),
    'custom_credential_write_files: The branch moved. Review a new plan.');
});
