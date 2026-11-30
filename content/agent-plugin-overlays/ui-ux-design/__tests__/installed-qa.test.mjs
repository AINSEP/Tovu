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

const overlaysDir = path.resolve(import.meta.dirname, '../..');

/** Serve the published design plugin with Tovu's real overlay through the installed read-only door. */
async function installedQa({ t }, _optional = {}) {
  const siteDir = await mkdtemp(path.join(tmpdir(), 'tovu-design-qa-'));
  t.after(() => forceRemove(siteDir));
  const source = await selectedPluginSourceRoot({ pluginIds: ['ui-ux-design'] });
  t.after(() => source.dispose());
  const layout = resolveAgentPluginLayout({ siteDir, env: {} });
  const seeded = await createTovuAgentPluginLifecycle({ layout }).seedBundledAgentPlugins({ layout, workspaceId: 'qa-site', sourceRoot: source.root });
  assert.equal(seeded.ledgerFailure, undefined);
  assert.equal(seeded.outcomes[0].status, 'seeded');
  const registry = createToolRegistry({});
  await registerInstalledAgentPluginTools({ registry, ctx: { workspaceId: 'qa-site', agentPluginLayout: layout, withExtensionApprovalPolicy } }, { overlaysDir });
  const executor = withReadOnlyToolConstraint({ inner: createToolExecutor({ registry }), deps: { registry } });
  const result = await executor.execute({ toolId: 'agent_plugin_ui_ux_design', input: { file: 'host/theme-screenshot-qa.md' },
    principal: constrainPrincipalToReadOnlyTools({ id: 'qa-reader' }), run: { id: 'qa-run' } });
  assert.equal(result.status, 'completed');
  return result.output.guidance;
}

test('installed design QA distinguishes desired widths, supported presets and returned evidence', async t => {
  const guidance = (await installedQa({ t })).replace(/\s+/g, ' ');
  assert.match(guidance, /360, 390, 768, 1024, 1280 and 1440px/);
  assert.match(guidance, /three named presets.*desktop.*tablet.*mobile/);
  assert.match(guidance, /cannot request arbitrary widths/);
  assert.match(guidance, /360, 390, 1024 and 1440px.*unverified/);
  assert.match(guidance, /viewportSize.*width.*height/);
  assert.match(guidance, /encoded.*width.*height.*viewport/s);
  assert.match(guidance, /savedFiles.*warnings/);
  assert.match(guidance, /Never report PASS.*required width.*unverified/);
});

test('installed design QA keeps inactive themes, saved drafts and the operator tab distinct', async t => {
  const guidance = (await installedQa({ t })).replace(/\s+/g, ' ');
  assert.match(guidance, /inactive.*themeId.*sitePath/);
  assert.match(guidance, /content_post_preview.*entry ID.*no themeId or viewport/);
  assert.match(guidance, /public.route.*cannot prove.*draft/);
  assert.match(guidance, /admin.capture_screenshot.*operator.*current tab/);
  assert.match(guidance, /may be absent in BYOK/);
  assert.match(guidance, /Do not activate.*publish.*enable.*widen.*for QA/);
});
