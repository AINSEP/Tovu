import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPluginToolPointer } from '../../bundled-catalog.js';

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

test('a primary-skill pointer names the normalized tool and its exact delegated call as mandatory', () => {
  assert.equal(formatPluginToolPointer({ pluginId: 'acme-office-v2' }), `MANDATORY — before you begin this task, make this one tool call and follow what it returns:

  agent_plugin_acme_office_v2({})

If your tools are proxied, that call is:
  mcp__jini__execute_delegated_tool({ "toolId": "agent_plugin_acme_office_v2", "input": {} })

Called with no argument, it returns this Agent Plugin's own instructions — not a summary, and
not background material you may skip. Follow them, including any files they direct you to load,
before you start work.`);
});
