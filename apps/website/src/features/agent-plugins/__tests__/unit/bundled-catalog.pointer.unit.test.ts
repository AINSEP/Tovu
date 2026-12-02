import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUNDLED_AGENT_PLUGINS_SEEDED_ENABLED, HOST_SOON_AGENT_PLUGINS,
  RETIRED_BUNDLED_AGENT_PLUGINS, RETIRED_PLUGIN_REPLACEMENTS, SELECTED_AGENT_PLUGIN_PACKAGES,
  formatPluginToolPointer, toAgentPluginToolId, translateRetiredPluginRefs,
} from '../../bundled-catalog.js';

test('explicit skill and supporting-file pointers name Tovu’s registered loader', () => {
  assert.equal(formatPluginToolPointer({ pluginId: 'synthetic', skill: 'other', file: 'references/permissions.md' }),
    'load_agent_plugin({"pluginId":"synthetic","skill":"other","file":"references/permissions.md"})');
  assert.equal(formatPluginToolPointer({ pluginId: 'synthetic', file: 'SKILL.md' }),
    'load_agent_plugin({"pluginId":"synthetic","file":"SKILL.md"})');
});

test('a skill-only pointer leaves the supporting file unspecified', () => {
  assert.equal(formatPluginToolPointer({ pluginId: 'synthetic', skill: 'other' }),
    'load_agent_plugin({"pluginId":"synthetic","skill":"other"})');
});

test('an eponymous pointer gives the mandatory direct and proxied calls with every hyphen folded', () => {
  assert.equal(toAgentPluginToolId({ pluginId: 'acme-office-tools' }), 'agent_plugin_acme_office_tools');
  assert.equal(formatPluginToolPointer({ pluginId: 'acme-office-tools' }), [
    'MANDATORY — before you begin this task, make this one tool call and follow what it returns:',
    '',
    '  agent_plugin_acme_office_tools({})',
    '',
    'If your tools are proxied, that call is:',
    '  mcp__jini__execute_delegated_tool({ "toolId": "agent_plugin_acme_office_tools", "input": {} })',
    '',
    "Called with no argument, it returns this Agent Plugin's own instructions — not a summary, and",
    'not background material you may skip. Follow them, including any files they direct you to load,',
    'before you start work.',
  ].join('\n'));
});

test('retired refs translate and deduplicate in first-occurrence order while preserving unknown ids and input', () => {
  const pluginRefIds = Object.freeze(['untouched', 'cloudflare-pages', 'deploy', 'fly', 'untouched', 'cloudflare', 'resend']);
  assert.deepEqual(translateRetiredPluginRefs({ pluginRefIds }), ['untouched', 'cloudflare', 'fly', 'resend']);
  assert.deepEqual(pluginRefIds, ['untouched', 'cloudflare-pages', 'deploy', 'fly', 'untouched', 'cloudflare', 'resend']);
  assert.deepEqual(translateRetiredPluginRefs({ pluginRefIds: [] }), []);
});

test('bundled seed, soon and retirement policies preserve the owner-selected capabilities', () => {
  assert.deepEqual(BUNDLED_AGENT_PLUGINS_SEEDED_ENABLED, new Set([
    'github', 'site-import', 'tovu-theme', 'how-tovu-works', 'ui-ux-design', 'kuinetic',
  ]));
  assert.deepEqual(HOST_SOON_AGENT_PLUGINS, new Set(['posthog', 'opentelemetry', 'stripe', 'sentry', 'google-forms']));
  assert.deepEqual(RETIRED_BUNDLED_AGENT_PLUGINS, new Map<string, string | readonly string[]>([
    ['tovu-deploy-fly', 'fly'],
    ['deploy', ['fly', 'render', 'railway', 'github', 'vercel', 'netlify', 'cloudflare', 'github-pages', 's3-compatible']],
    ['cloudflare-pages', 'cloudflare'], ['create-tovu-theme', 'tovu-theme'], ['tovuize-site', 'tovu-theme'], ['formspree', []],
  ]));
  assert.deepEqual(RETIRED_PLUGIN_REPLACEMENTS, new Map([['deploy', 'fly'], ['cloudflare-pages', 'cloudflare']]));
  // The public map is the build's selection, so check each real row, not just a second list of ids.
  assert.equal(SELECTED_AGENT_PLUGIN_PACKAGES.get('charts-recharts'), '@jini-ai/agent-plugins/charts-recharts');
  assert.equal(SELECTED_AGENT_PLUGIN_PACKAGES.has('charts-echarts'), false);
  assert.equal(SELECTED_AGENT_PLUGIN_PACKAGES.has('formspree'), false);
  for (const [pluginId, specifier] of SELECTED_AGENT_PLUGIN_PACKAGES) {
    assert.equal(specifier, `@jini-ai/agent-plugins/${pluginId}`);
    assert.equal(RETIRED_BUNDLED_AGENT_PLUGINS.has(pluginId), false);
  }
});
