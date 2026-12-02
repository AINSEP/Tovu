/**
 * @file `chatSurfaces` is the renderer's only statement of which Jini implementations fill the chat
 * pane's surface ports. `main.tsx` (the sole importer) is never loaded by a test, so without this file
 * a port silently re-pointed at the wrong implementation — or dropped — would go unnoticed.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { McpUiHost } from '@jini-ai/ui/mcp-ui';
import { DEFAULT_INTERACTIVE_UI_REGISTRY } from '@jini-ai/ui/interactive-ui';
import { buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';
import { getAgentModelContext } from '@jini-ai/agentic/dom';
import { chatSurfaces } from './jini-surfaces.js';

test('every chat surface port is filled by the Jini implementation Tovu chose', () => {
  assert.equal(chatSurfaces.mcpUi.Host, McpUiHost);
  assert.equal(chatSurfaces.interactiveUi.defaultRegistry, DEFAULT_INTERACTIVE_UI_REGISTRY);
  assert.equal(chatSurfaces.a2ui.catalogFromRegistry, buildA2uiCatalogFromRegistry);
  assert.equal(chatSurfaces.page.getModelContext, getAgentModelContext);
});

test('chatSurfaces declares exactly the four surface ports, no stray or missing one', () => {
  assert.deepEqual(Object.keys(chatSurfaces).sort(), ['a2ui', 'interactiveUi', 'mcpUi', 'page']);
});
