import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantCliPermissions } from '@tovu/contracts/assistant-native-fallbacks';
import { buildAssistantFilesystemNotices } from '../assistant-filesystem-notices.js';

test('personal MCP opt-in discloses its boundary; personal hooks and permissions follow the personal settings toggle', () => {
  const capabilities = assistantCliPermissions({ enabled: true }).capabilities;
  for (const userMcp of [false, true]) {
    const notice = buildAssistantFilesystemNotices({ agentId: 'claude', capabilities: { ...capabilities, userMcp, userSettings: true } }, { platform: 'darwin' });
    assert.equal(notice.includes('Personal MCP servers are not folder-limited.'), userMcp);
    // owner decision 2026-11-30: enabled personal settings load normally.
    assert.equal(notice.includes('Site chat does not inherit your personal Claude hooks or permissions.'), false);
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

test('personal-settings OFF is disclosed without claiming an unconditional restriction', () => {
  const capabilities = assistantCliPermissions({ enabled: true, capabilities: { userSettings: false } }).capabilities;
  assert.match(buildAssistantFilesystemNotices({ agentId: 'claude', capabilities }), /personal Claude hooks or permissions/);
});
