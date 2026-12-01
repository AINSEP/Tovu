import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBaseSystemOverlay, buildBashGuidanceBlock } from '../assistant-system-overlay.js';

test('an attached picture and saved tool result have a safe first read in every chat permission mode', () => {
  for (const nativeToolAccess of [false, true]) for (const prohibited of [false, true]) {
    const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: prohibited }, { nativeToolAccess });
    // owner decision 2026-11-30: full-access fallback is allowed after tool discovery.
    if (nativeToolAccess) {
      assert.match(overlay, /If no tool can do the job, use the native fallback and name the missing tool/);
      assert.match(overlay, /read_tool_result/);
      assert.doesNotMatch(overlay, /Never use Bash/);
      continue;
    }
    assert.match(overlay, /Attachments and saved tool results/);
    assert.match(overlay, /read_tool_result/);
    assert.match(overlay, /native Read\/image tool/);
    assert.match(overlay, /Never use Bash, shell commands or scripts to inspect attachments or saved tool results/);
    assert.match(overlay, /chat_list_pending_attachments/);
  }
  assert.doesNotMatch(buildBashGuidanceBlock({ disallowedTools: ['Bash'] }), /Read remains available only for reading Tovu's own source/);
});

test('a pending image job advertises a real wait before polling without a red Bash sleep row', () => {
  for (const nativeToolAccess of [false, true]) {
    const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { nativeToolAccess });
    // owner decision 2026-11-30: wait tools are preferred, not an extra Bash ban.
    if (nativeToolAccess) {
      assert.match(overlay, /wait_for for polling when available/);
      assert.doesNotMatch(overlay, /Never use Bash or shell sleep/);
      continue;
    }
    assert.match(overlay, /wait_for\(\{seconds:/);
    assert.match(overlay, /poll_after_seconds/);
    assert.match(overlay, /Never use Bash or shell sleep between polls/);
    assert.match(overlay, /describe_tool.*jobs_wait/);
  }
});
