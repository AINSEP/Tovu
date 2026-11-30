import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { createTovuAgentPluginLifecycle } from '../../../../apps/website/src/features/agent-plugins/lifecycle.ts';
import { resolveAgentPluginLayout } from '../../../../apps/website/src/features/agent-plugins/layout.ts';
import { registerInstalledAgentPluginTools } from '../../../../apps/website/src/features/agent-plugins/tool-registrations.ts';
import { selectedPluginSourceRoot } from '../../../../apps/website/src/features/agent-plugins/__tests__/fixtures/bundled-source-root.ts';
import { forceRemove } from '../../../../apps/website/src/features/agent-plugins/__tests__/fixtures/force-remove.ts';
import { withExtensionApprovalPolicy } from '../../../../apps/website/src/assistant/assistant-tool-approval-policy.ts';
import { constrainPrincipalToReadOnlyTools, withReadOnlyToolConstraint } from '../../../../apps/website/src/assistant/read-only-tool-constraint.ts';

/** Exercise delivery of the actual host file, including the installed plugin's normal gate. */
async function installedMapping({ t }, _optional = {}) {
  const siteDir = await mkdtemp(path.join(tmpdir(), 'tovu-import-mapping-'));
  t.after(() => forceRemove(siteDir));
  const source = await selectedPluginSourceRoot({ pluginIds: ['site-import'] });
  t.after(() => source.dispose());
  const layout = resolveAgentPluginLayout({ siteDir, env: {} });
  const workspaceId = 'import-site';
  const seeded = await createTovuAgentPluginLifecycle({ layout }).seedBundledAgentPlugins({ layout, workspaceId, sourceRoot: source.root });
  assert.equal(seeded.ledgerFailure, undefined);
  assert.equal(seeded.outcomes.length, 1);
  assert.equal(seeded.outcomes[0].status, 'seeded');
  const registry = createToolRegistry({});
  await registerInstalledAgentPluginTools({ registry, ctx: { workspaceId, agentPluginLayout: layout, withExtensionApprovalPolicy } },
    { overlaysDir: path.resolve(import.meta.dirname, '../..') });
  const executor = withReadOnlyToolConstraint({ inner: createToolExecutor({ registry }), deps: { registry } });
  const result = await executor.execute({ toolId: 'agent_plugin_site_import', input: { file: 'host/content-mapping.md' },
    principal: constrainPrincipalToReadOnlyTools({ id: 'import-reader' }), run: { id: 'import-run' } });
  assert.equal(result.status, 'completed');
  return result.output.guidance.replace(/\s+/g, ' ');
}

test('installed import mapping reads each SEO version before writing and reconciles conflicts', async t => {
  const mapping = await installedMapping({ t });
  const seo = mapping.slice(mapping.indexOf('## 8. SEO per entry'), mapping.indexOf('## 9. Menu'));
  assert.match(seo, /content_read\.seo_entry_meta.*"id".*expectedVersion/s);
  assert.match(seo, /meta\.version.*expectedVersion/);
  assert.match(seo, /SEO and content.*share.*version/);
  assert.match(seo, /either write.*invalidates.*earlier.*version/);
  assert.doesNotMatch(mapping, /SEO version.*independent/);
  assert.match(seo, /omitted fields.*unchanged.*null.*clear/);
  assert.match(mapping, /VERSION_CONFLICT.*re-read.*overlap.*ask/s);
  assert.match(mapping, /Never retry.*replacing.*expectedVersion/s);
  assert.match(mapping, /each batch item.*own.*expectedVersion/);
});

test('installed import mapping preserves the complete menu and requires proven ownership before reuse', async t => {
  const mapping = await installedMapping({ t });
  const menu = mapping.slice(mapping.indexOf('## 9. Menu'), mapping.indexOf('## 10. Redirects'));
  assert.match(menu, /content_read\.menu.*"id".*menus_update_menu_tree/s);
  assert.match(menu, /whole.tree replace.*every retained item.*children.*attrs/s);
  assert.match(menu, /entryType.*lastKnownHref.*unchanged/);
  assert.match(menu, /expectedVersion.*returned.*version/);
  assert.match(mapping, /public.URL and local.folder.*provenance/s);
  assert.match(menu, /matching slug.*not.*permission.*replace/s);
  assert.match(menu, /current.*menu.*serving.*approved.*cutover/s);
});

test('installed import mapping gives forms a native handoff without changing delivery or submitting data', async t => {
  const mapping = await installedMapping({ t });
  const forms = mapping.slice(mapping.indexOf('## 11. Forms'));
  assert.match(forms, /excluded from automatic migration.*explicitly asks.*rebuild/s);
  assert.match(forms, /content_read\.form_definition.*"id".*forms_update_definition/s);
  assert.match(forms, /formId.*opaque id.*not.*slug/);
  assert.match(forms, /expectedVersion.*definition.*version/);
  assert.match(forms, /complete.*fields.*existing field ids.*cannot.*dropped/);
  assert.match(forms, /forms_list_providers.*answer location.*validation/);
  assert.match(forms, /data-embed-config=.*"type":"form","id":"/);
  assert.match(forms, /rich.text.*contact-form.*widgets_insert_embed/);
  assert.match(forms, /source.*action.*endpoint.*not.*reused/);
  assert.match(forms, /Do not submit.*test.*without.*authorization/);
  assert.match(forms, /delivery.*unverified.*VERIFY IN CLOUD/);
});
