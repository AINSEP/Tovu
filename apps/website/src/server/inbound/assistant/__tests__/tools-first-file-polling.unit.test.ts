import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { bundledAgentPluginsDir } from '#src/platform/site-dir/product-root';
import { buildBaseSystemOverlay, BASH_GUIDANCE_BLOCK } from '../assistant-system-overlay.js';

// The read order and polling routes moved to the how-tovu-works playbook; the shell bans stay in every overlay.
const playbook = readFileSync(path.join(bundledAgentPluginsDir({}, { env: {} }), 'how-tovu-works', 'skills', 'how-tovu-works', 'SKILL.md'), 'utf8');

test('an attached picture and saved tool result have a safe first read in every chat permission mode', () => {
  for (const nativeToolAccess of [false, true]) for (const prohibited of [false, true]) {
    const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: prohibited }, { nativeToolAccess });
    assert.match(overlay, /Never use Bash, shell commands or scripts to inspect attachments or saved tool results/);
  }
  assert.match(playbook, /Delivered image first, then `chat_list_pending_attachments`, `media_view_image`, native Read/);
  assert.match(playbook, /`read_tool_result` until nextOffset is null/);
  assert.doesNotMatch(BASH_GUIDANCE_BLOCK, /Read remains available only for reading Tovu's own source/);
});

test('a pending image job advertises a real wait before polling without a red Bash sleep row', () => {
  for (const nativeToolAccess of [false, true]) {
    assert.match(buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { nativeToolAccess }), /never use shell sleep between polls/);
  }
  assert.match(playbook, /Pending job: `wait_for` with its poll_after_seconds/);
});

test('image URL guidance offers import before using the library viewer', () => {
  assert.match(playbook, /Image URL to inspect.*Offer import first/);
  assert.match(playbook, /`media_import_from_url`.*`media_view_image` by ID or slug/);
});

test('the image route waits for approval and preserves nearby drawing and accessibility guidance', () => {
  assert.match(playbook, /Image URL to inspect.*Offer import first\. On approval, .*media_import_from_url/);
  assert.match(playbook, /Show, draw or chart.*assistant_render_ui/);
  assert.match(playbook, /Use my picture.*alt="" for decoration/);
});
