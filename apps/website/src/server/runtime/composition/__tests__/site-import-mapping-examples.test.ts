import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Validator, type Schema } from '@cfworker/json-schema';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { toolsToList, type McpToolDef } from '@jini-ai/mcp';
import { realToolCatalog } from '#src/assistant/__tests__/real-tool-catalog.fixture';

const mappingUrl = new URL('../../../../../../../content/agent-plugin-overlays/site-import/host/content-mapping.md', import.meta.url);
interface Example { toolId: string; input: Record<string, unknown> }
const writeIds = ['seo_set_entry_overrides', 'menus_update_menu_tree', 'forms_update_definition'];

test('import update examples use production tools, canonical reads and required per-record versions', async () => {
  const text = await readFile(mappingUrl, 'utf8');
  const examples = [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]!) as Example);
  assert.deepEqual(examples.map(example => example.toolId), [
    'content_read.seo_entry_meta', 'seo_set_entry_overrides', 'content_read.menu', 'menus_update_menu_tree',
    'forms_list_providers', 'content_read.form_definition', 'forms_create_definition', 'forms_update_definition',
  ]);
  const { registry, catalog } = await realToolCatalog({});
  try {
    const validation = createToolRegistry({});
    const schemas = new Map<string, Validator>();
    for (const toolId of new Set(examples.map(example => example.toolId))) {
      assert.ok(registry.has({ toolId }), `${toolId} must be callable`);
      const descriptor = registry.list({}).find(tool => tool.id === toolId)!;
      // Use the published MCP shape: it scopes embedded recursive refs before validation.
      // Compile a copy because the validator adds metadata to otherwise immutable schemas.
      const [published] = toolsToList({ tools: [{ name: toolId, description: descriptor.description ?? toolId,
        inputSchema: descriptor.inputSchema as McpToolDef['inputSchema'], handler: ({ args }) => args }] });
      schemas.set(toolId, new Validator(structuredClone(published!.inputSchema) as Schema, '2020-12', true));
      validation.register({ descriptor, policy: { authorize: () => 'allow' }, handler: async ctx => ctx.input });
    }
    const executor = createToolExecutor({ registry: validation });
    const execute = ({ toolId, input }: Example) => executor.execute({ toolId, input, principal: { id: 'import-schema' }, run: { id: 'import-schema' } });
    for (const example of examples) {
      assert.equal(schemas.get(example.toolId)!.validate(example.input).valid, true, example.toolId);
      const result = await execute(example);
      assert.equal(result.status, 'completed', `${example.toolId}: ${result.error}`);
      assert.deepEqual(result.output, example.input);
      if (example.toolId.startsWith('content_read.')) assert.deepEqual(Object.keys(example.input), ['id']);
    }
    for (const toolId of writeIds) {
      const example = examples.find(candidate => candidate.toolId === toolId)!;
      const { expectedVersion, ...withoutVersion } = example.input;
      assert.equal(typeof expectedVersion, 'number');
      for (const input of [withoutVersion, { ...example.input, expectedVersion: 'latest' }]) {
        assert.equal(schemas.get(toolId)!.validate(input).valid, false, `${toolId} must refuse an absent or invented version`);
      }
    }
    const menu = examples.find(example => example.toolId === 'menus_update_menu_tree')!;
    assert.equal(schemas.get(menu.toolId)!.validate({ ...menu.input,
      items: [{ id: 'parent', target: { kind: 'route', route: 'home' },
        children: [{ id: 'child', target: { kind: 'entryRef' } }] }],
    }).valid, false, 'nested menu items must still satisfy the recursive target schema');
  } finally { catalog.dispose(); }
});
