import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('credit balance guidance covers pending sign-in and authorized balance lookup', async () => {
  const guidance = await readFile(new URL('../GUIDANCE.md', import.meta.url), 'utf8');
  const section = guidance.match(/### Checking the credit balance\n([\s\S]*?)(?=\n###? |$)/)?.[1] ?? '';
  assert.match(section, /waiting-for-sign-in.*cannot read the credit balance/);
  assert.match(section, /external_mcp_probe_connection/);
  assert.match(section, /admitted read-only balance or usage tool/);
  assert.match(section, /Higgsfield account dashboard/);
});
