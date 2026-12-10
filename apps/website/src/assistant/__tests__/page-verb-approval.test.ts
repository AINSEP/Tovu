import assert from 'node:assert/strict';
import test from 'node:test';
import { PAGE_CAPABILITIES } from '@jini-ai/agentic';
import { TOOL_APPROVAL_POLICY } from '../../contracts/headless/index.js';

/**
 * @file Jini 0.7.11 added five page verbs to `PAGE_CAPABILITIES` with no classification in this
 * table, and the agent daemon refused to start (BUG-1, 2026-12-10). This runs in
 * `.github/workflows/jini-published-typecheck.yml` against the registry @jini-ai/* versions, so a
 * Jini bump that adds a page verb fails on push instead of taking the assistant down.
 */

test('every page verb the installed @jini-ai/agentic exports has a Tovu approval classification', () => {
  const missing = PAGE_CAPABILITIES.map(capability => capability.id).filter(id => !Object.hasOwn(TOOL_APPROVAL_POLICY, id));
  assert.deepEqual(missing, [], `classify these page verbs in Tovu's approval table: ${missing.join(', ')}`);
});

test('the page verbs Jini 0.7.11 added (and page.batch) run directly, like the verbs they resemble', () => {
  // Read-shaped verbs match page.scroll_to; go_back and press_key match page.navigate; upload_file
  // only sets a file input (the form's own submit is the write), like page.fill.
  const expected = {
    'page.scroll': 'read', 'page.wait_for': 'read',
    'page.go_back': 'edit', 'page.press_key': 'edit', 'page.upload_file': 'edit',
    // @jini-ai/daemon's batch runs those steps in order; each step keeps its own approval.
    'page.batch': 'edit',
  } as const;
  for (const [id, actionClass] of Object.entries(expected)) {
    assert.deepEqual(TOOL_APPROVAL_POLICY[id], { class: actionClass, confirmation: 'direct' }, id);
  }
});
