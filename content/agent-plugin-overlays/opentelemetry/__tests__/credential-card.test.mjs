import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parsePluginCredentialCards } from '@jini-ai/agent-plugins/connect';
import { packAgentPluginDirectory } from '../../../../apps/website/src/features/agent-plugins/lifecycle.ts';
import { agentPluginSourceDir } from '../../../../development/test-support/agent-plugin-source.mjs';

// Moved from content/agent-plugins/opentelemetry (D-W): the plugin ships as @jini-ai/agent-plugins/opentelemetry; this Tovu-bound test reads it from there.
const PLUGIN_ROOT = agentPluginSourceDir({ pluginId: 'opentelemetry' });

const root = PLUGIN_ROOT;
const raw = readFileSync(path.join(root, 'plugin.json'), 'utf8');

test('opentelemetry: one provider-settings card that saves the observability-opentelemetry provider plugin through the host', () => {
  const parsed = parsePluginCredentialCards({ raw });
  assert.equal(parsed.ok, true, parsed.reason);
  const [card, ...rest] = parsed.descriptors;
  assert.equal(rest.length, 0);
  assert.equal(card.providerId, 'opentelemetry');
  assert.equal(card.saveKind, 'provider-settings');
  assert.equal(card.saveTarget, 'observability-opentelemetry');
  assert.equal(card.title, 'Connect OpenTelemetry (Grafana Cloud, Honeycomb…)');
  assert.match(card.helpUrl, /^https:\/\//);
  assert.equal(card.baseUrl, '', 'the provider plugin owns every destination');
  assert.equal(card.fields, undefined, 'the provider plugin declares the fields');
  assert.equal(JSON.parse(raw).extensions.jini.displayName, 'OpenTelemetry');
});

test('opentelemetry: the skill checks provider_status and offers reuse before that card, and never takes a key in chat', () => {
  const portableSkill = readFileSync(path.join(root, 'skills/opentelemetry/SKILL.md'), 'utf8');
  const guidance = readFileSync(new URL('../GUIDANCE.md', import.meta.url), 'utf8');
  const skill = portableSkill + '\n' + guidance;
  assert.match(portableSkill, /^---\nname: opentelemetry\ndescription: .+\n---\n/);
  assert.match(guidance, /If a key is needed, first call `credential_copy_from_project`/);
  assert.match(guidance, /Only if nothing fits or the person chooses \*\*Enter a new key\*\*/);
  assert.ok(skill.includes('credential_save {kind:"plugin-provider", target:"opentelemetry"}'));
  assert.ok(skill.includes('provider_status {pluginId:"observability-opentelemetry"}'));
  assert.match(skill, /Never ask for (a|the) .+ in chat/);
});

test('opentelemetry: packs as a bundled plugin with no MCP servers and no code', async () => {
  const packed = await packAgentPluginDirectory({ sourceDir: root });
  assert.ok(packed.files.includes('skills/opentelemetry/SKILL.md'));
  assert.ok(packed.files.every(file => !/\.(m?js|ts)$/.test(file) || file.startsWith('__tests__/')), 'guidance only');
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'mcp.json'), 'utf8')).mcpServers, {});
});
