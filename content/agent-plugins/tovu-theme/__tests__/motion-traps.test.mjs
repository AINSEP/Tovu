import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('the motion guide warns about the wipe threshold and shared-parent pin traps', async () => {
  const guide = (await readFile(new URL('../skills/tovu-theme/references/motion.md', import.meta.url), 'utf8')).replace(/\s+/g, ' ');
  assert.match(guide, /Do not put `threshold:` on a `wipe-\*` reveal/);
  assert.match(guide, /Give each `pin-section` target its own wrapper element/);
});
