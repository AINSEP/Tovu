import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantCliPermissions } from '@tovu/contracts/assistant-native-fallbacks';
import { buildAssistantFilesystemNotices } from '../assistant-filesystem-notices.js';

test('the notice never mentions personal MCP servers, even for a leftover saved value; personal hooks and permissions are always excluded', () => {
  const capabilities = assistantCliPermissions({ enabled: true }).capabilities;
  for (const userMcp of [false, true]) {
    const notice = buildAssistantFilesystemNotices({ agentId: 'claude', capabilities: { ...capabilities, userMcp, userSettings: true } }, { platform: 'darwin' });
    assert.doesNotMatch(notice, /Personal MCP servers/);
    assert.ok(notice.includes('Site chat does not inherit your personal Claude hooks or permissions.'));
    assert.doesNotMatch(notice, /OUTSIDE_CANARY_NAME|OUTSIDE_CANARY_CONTENT/);
  }
});

test('Windows shell disclosure follows the shell grant and only the Claude sandbox exception', () => {
  const capabilities = assistantCliPermissions({ enabled: true }).capabilities;
  for (const shell of [false, true]) {
    const notice = buildAssistantFilesystemNotices({ agentId: 'claude', capabilities: { ...capabilities, shell } }, { platform: 'win32' });
    assert.equal(notice.includes('shell is not folder-limited on this platform'), shell);
  }
  assert.equal(buildAssistantFilesystemNotices({ agentId: 'codex', capabilities }, { platform: 'win32' }), '');
});
