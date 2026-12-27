import path from 'node:path';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseAgentPluginManifest } from '@jini-ai/agent-plugins/lifecycle';
import { parseAgentPluginMcpConfig } from '@jini-ai/agent-plugins/lifecycle';
import { processComposedBundledSourceRoot } from '../../../../apps/website/src/features/agent-plugins/__tests__/fixtures/bundled-source-root.ts';

// Read the same package and host policy that are composed for the shipped product.
const PLUGIN_ROOT = path.join(await processComposedBundledSourceRoot(), 'composio');

test('the hosted connection supports browser sign-in without inline credentials', async () => {
  const manifest = JSON.parse(await readFile(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
  const config = JSON.parse(await readFile(path.join(PLUGIN_ROOT, 'mcp.json'), 'utf8'));
  assert.equal(parseAgentPluginManifest({ value: manifest }).ok, true);
  assert.equal(parseAgentPluginMcpConfig({ value: config }, { pluginManifest: manifest }).ok, true);
  assert.deepEqual(config.mcpServers.composio, {
    type: 'streamable-http', url: 'https://connect.composio.dev/mcp', authMode: 'oauth',
  });
  const skill = await readFile(path.join(PLUGIN_ROOT, 'skills/composio/SKILL.md'), 'utf8');
  assert.match(skill, /\*\*Sign in\.\*\* Connect the account\. It provisions the declared\s+connection, shows the secure browser sign-in card/);
  assert.match(skill, /Do not grant.*COMPOSIO_REMOTE_WORKBENCH/s);
  assert.match(skill, /COMPOSIO_REMOTE_BASH_TOOL/);
  assert.match(skill, /Never ask the user for a Composio API key/);
});
