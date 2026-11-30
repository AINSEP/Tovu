import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Validator, type Schema } from '@cfworker/json-schema';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { realToolCatalog } from '#src/assistant/__tests__/real-tool-catalog.fixture';

const qaUrl = new URL('../../../../../../../content/agent-plugin-overlays/ui-ux-design/host/theme-screenshot-qa.md', import.meta.url);
interface Example { toolId: string; input: Record<string, unknown> }

test('design QA examples use callable production tools and only their supported target inputs', async () => {
  const text = await readFile(qaUrl, 'utf8');
  const examples = [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]!) as Example);
  assert.deepEqual(examples.map(example => example.toolId), ['web_screenshot_page', 'web_screenshot_page', 'web_screenshot_page', 'content_post_preview']);
  const { registry, catalog } = await realToolCatalog({});
  try {
    const validation = createToolRegistry({});
    const schemas = new Map<string, Validator>();
    for (const toolId of new Set(examples.map(example => example.toolId))) {
      assert.ok(registry.has({ toolId }), `${toolId} must be callable`);
      const descriptor = registry.list({}).find(tool => tool.id === toolId)!;
      // The registry normalizes input; handlers own schema validation. Check the raw examples too.
      schemas.set(toolId, new Validator(descriptor.inputSchema as Schema));
      validation.register({ descriptor, policy: { authorize: () => 'allow' }, handler: async ctx => ctx.input });
    }
    const executor = createToolExecutor({ registry: validation });
    const execute = ({ toolId, input }: Example) => executor.execute({ toolId, input, principal: { id: 'qa-schema' }, run: { id: 'qa-schema' } });
    for (const example of examples) {
      assert.equal(schemas.get(example.toolId)!.validate(example.input).valid, true, example.toolId);
      const result = await execute(example);
      assert.equal(result.status, 'completed', `${example.toolId}: ${result.error}`);
      assert.deepEqual(result.output, example.input);
    }
    assert.deepEqual(examples.slice(0, 3).map(example => example.input.viewport), ['desktop', 'tablet', 'mobile']);
    for (const example of examples.slice(0, 3)) {
      assert.equal(example.input.themeId, 'reference-copy');
      assert.equal(example.input.sitePath, '/about');
      assert.equal(example.input.fullPage, true);
    }
    for (const input of [{ sitePath: '/about', viewport: 390 }, { sitePath: '/about', viewport: 'mobile', width: 390 }]) {
      assert.equal(schemas.get('web_screenshot_page')!.validate(input).valid, false, 'QA must not invent arbitrary viewport inputs');
    }
    for (const extra of [{ themeId: 'reference-copy' }, { viewport: 'mobile' }]) {
      assert.equal(schemas.get('content_post_preview')!.validate({ id: 'draft-page', ...extra }).valid, false);
    }
  } finally { catalog.dispose(); }
});
