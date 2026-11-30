import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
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
    for (const toolId of new Set(examples.map(example => example.toolId))) {
      assert.ok(registry.has({ toolId }), `${toolId} must be callable`);
      const descriptor = registry.list({}).find(tool => tool.id === toolId)!;
      // Retain production admission without capturing, activating or publishing anything.
      validation.register({ descriptor, policy: { authorize: () => 'allow' }, handler: async ctx => ctx.input });
    }
    const executor = createToolExecutor({ registry: validation });
    const execute = ({ toolId, input }: Example) => executor.execute({ toolId, input, principal: { id: 'qa-schema' }, run: { id: 'qa-schema' } });
    for (const example of examples) {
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
      assert.equal((await execute({ toolId: 'web_screenshot_page', input })).status, 'failed', 'QA must not invent arbitrary viewport inputs');
    }
    for (const extra of [{ themeId: 'reference-copy' }, { viewport: 'mobile' }]) {
      assert.equal((await execute({ toolId: 'content_post_preview', input: { id: 'draft-page', ...extra } })).status, 'failed');
    }
  } finally { catalog.dispose(); }
});
