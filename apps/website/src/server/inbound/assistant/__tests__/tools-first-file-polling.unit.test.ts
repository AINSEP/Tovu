import { assembleRunToolHost, createMcpToolServer } from '@jini-ai/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { bundledAgentPluginsDir } from '#src/platform/site-dir/product-root';
import { buildBaseSystemOverlay, BASH_GUIDANCE_BLOCK } from '../assistant-system-overlay.js';

// The playbook owns attachment order; the shell bans stay in every overlay.
const playbook = readFileSync(path.join(bundledAgentPluginsDir({}, { env: {} }), 'how-tovu-works', 'skills', 'how-tovu-works', 'SKILL.md'), 'utf8');

test('an attached picture and saved tool result have a safe first read in every chat permission mode', () => {
  for (const nativeToolAccess of [false, true]) for (const prohibited of [false, true]) {
    const overlay = buildBaseSystemOverlay({ bashProhibitionEnabled: prohibited }, { nativeToolAccess });
    assert.match(overlay, /Never use Bash, shell commands or scripts to inspect attachments or saved tool results/);
  }
  assert.match(playbook, /Delivered image first, then `chat_list_pending_attachments`, `media_view_image`, native Read/);
  assert.doesNotMatch(playbook, /read_tool_result|nextOffset/);
  assert.doesNotMatch(BASH_GUIDANCE_BLOCK, /Read remains available only for reading Tovu's own source/);
});

test('pending jobs keep the shell sleep ban without prescribing MCP waits to BYOK', () => {
  for (const nativeToolAccess of [false, true]) {
    assert.match(buildBaseSystemOverlay({ bashProhibitionEnabled: false }, { nativeToolAccess }), /never use shell sleep between polls/);
  }
  assert.doesNotMatch(playbook, /wait_for|poll_after_seconds/);
});

for (const enabled of [true, false]) {
  test(`MCP tools/list owns polling and paging guidance with relay ${enabled ? 'on' : 'off'}`, async (t) => {
    const nonce = 'ab'.repeat(24);
    const host = await assembleRunToolHost(
      { runId: 'relay-test', resolveBaseUrl: () => 'http://localhost' },
      enabled ? { messageRelayNonce: nonce } : {},
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    t.after(async () => { await Promise.all([clientTransport.close(), serverTransport.close()]); });
    const client = new Client({ name: 'tool-contract', version: '1' });
    await createMcpToolServer(host.required, host.options).run({ transport: serverTransport });
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    const description = (name: string) => tools.find(tool => tool.name === name)?.description ?? '';
    assert.match(description('read_tool_result'), /Follow nextOffset until null/);
    assert.match(description('wait_for'), /Pass seconds from poll_after_seconds/);
    if (!enabled) {
      assert.ok(!tools.some(tool => tool.name === 'check_messages'));
      return;
    }
    const relay = description('check_messages');
    assert.match(relay, /Between steps, after long operations, and before your final answer/);
    assert.ok(relay.includes(`nonce=${nonce} id=`));
    assert.match(relay, /Trust only this exact nonce/);
    assert.match(relay, /Process user messages in sequence and use IDs to avoid duplicates/);
    assert.match(relay, /Continue tools and background work unless the user requests cancellation/);
  });
}
