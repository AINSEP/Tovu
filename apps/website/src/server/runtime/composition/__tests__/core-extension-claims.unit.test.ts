import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveClaimConflicts } from '@jini-ai/plugins/host';
import { TOVU_CORE_EXTENSION_CLAIMS } from '../core-extension-claims.js';

for (const permission of ['mail.send', 'pages.edit_html', 'site-backup.push', 'assistant.confirm', 'fs_files.read', 'publish_content.apply']) {
  test(`a plugin cannot claim core permission ${permission}`, () => {
    const result = resolveClaimConflicts({ owners: [
      { id: 'core', claims: TOVU_CORE_EXTENSION_CLAIMS },
      { id: 'plugin', claims: [{ kind: 'permission', key: permission, mode: 'exclusive' }] },
    ] });
    assert.deepEqual(result.accepted, ['core']);
    assert.equal(result.refused.get('plugin')?.[0]?.heldBy, 'core');
  });
}
