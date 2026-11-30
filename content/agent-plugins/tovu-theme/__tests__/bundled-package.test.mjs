import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createToolRegistry } from '@jini-ai/core';
import { createToolExecutor } from '@jini-ai/daemon';
import { packAgentPluginDirectory, createTovuAgentPluginLifecycle } from '../../../../apps/website/src/features/agent-plugins/lifecycle.ts';
import { resolveAgentPluginLayout } from '../../../../apps/website/src/features/agent-plugins/layout.ts';
import { registerInstalledAgentPluginTools } from '../../../../apps/website/src/features/agent-plugins/tool-registrations.ts';
import { agentPluginActivations } from '../../../../apps/website/src/features/agent-plugins/activation-effects.ts';
import { forceRemove } from '../../../../apps/website/src/features/agent-plugins/__tests__/fixtures/force-remove.ts';
import { withExtensionApprovalPolicy } from '../../../../apps/website/src/assistant/assistant-tool-approval-policy.ts';
import { constrainPrincipalToReadOnlyTools, withReadOnlyToolConstraint } from '../../../../apps/website/src/assistant/read-only-tool-constraint.ts';

const packageRoot = path.resolve(import.meta.dirname, '..');
const workspaceId = 'workspace-local';
const toolId = 'agent_plugin_tovu_theme';

/** Seed the real bundle and serve it through the same gated registration used by site/CLI tools. */
async function installedTheme({ t }, _optional = {}) {
  const siteDir = await mkdtemp(path.join(tmpdir(), 'theme-reference-guidance-'));
  t.after(() => forceRemove(siteDir));
  const sourceRoot = path.join(siteDir, 'bundled');
  await cp(packageRoot, path.join(sourceRoot, 'tovu-theme'), { recursive: true });
  const layout = resolveAgentPluginLayout({ siteDir, env: {} });
  const lifecycle = createTovuAgentPluginLifecycle({ layout });
  const seeded = await lifecycle.seedBundledAgentPlugins({ layout, workspaceId, sourceRoot });
  assert.equal(seeded.ledgerFailure, undefined);
  assert.equal(seeded.outcomes.length, 1);
  assert.equal(seeded.outcomes[0].status, 'seeded');
  const registry = createToolRegistry({});
  await registerInstalledAgentPluginTools({ registry, ctx: { workspaceId, agentPluginLayout: layout, withExtensionApprovalPolicy } },
    { overlaysDir: path.join(siteDir, 'no-overlays') });
  assert.ok(registry.has({ toolId }));
  const executor = withReadOnlyToolConstraint({ inner: createToolExecutor({ registry }), deps: { registry } });
  const call = async ({ input }, _options = {}) => executor.execute({ toolId, input,
    principal: constrainPrincipalToReadOnlyTools({ id: 'theme-reader' }), run: { id: 'theme-reference' } });
  return { call, layout };
}

test('installed theme guidance routes a named page to the page recipe before any theme scaffold', async t => {
  const { call } = await installedTheme({ t });
  const result = await call({ input: {} });
  assert.equal(result.status, 'completed');
  const skill = result.output.guidance;
  const scope = skill.slice(skill.indexOf('## C0 — Choose the requested scope'), skill.indexOf('## C1 — Scaffold'));
  assert.match(scope, /named page or section/);
  assert.match(scope, /file: "references\/page-reference-recipe\.md"/);
  assert.match(scope, /Stop after that recipe; do not continue into C1–C5/);
  assert.match(scope, /C1–C5 apply only.*whole.site.*theme/s);
  assert.match(skill, /content_post_preview.*entry ID/);
  assert.match(skill, /viewportSize.*width.*height/);
  assert.doesNotMatch(skill, /mobile \(~375px\)/);
});

test('the installed page recipe is readable through the read-only gateway and revoked when disabled', async t => {
  const { call, layout } = await installedTheme({ t });
  const input = { file: 'references/page-reference-recipe.md' };
  const result = await call({ input });
  assert.equal(result.status, 'completed');
  const recipe = result.output.guidance;
  assert.match(recipe, /# Match a named page or section/);
  assert.match(recipe, /pages_read_html.*version/);
  assert.match(recipe, /pages_write_html.*expectedVersion/);
  assert.match(recipe, /written === true/);
  assert.match(recipe, /ok: true.*result\.written === true/);
  assert.match(recipe, /VERSION_CONFLICT.*overlap.*ask/s);
  assert.match(recipe, /rich.text.*routine edits/i);
  assert.match(recipe, /content_post_preview.*entry ID/);
  assert.match(recipe, /published.route screenshot.*draft/s);
  assert.match(recipe, /Keep the page draft/);
  assert.match(recipe, /only the reviewed page/);
  assert.doesNotMatch(recipe, /theme_duplicate|theme_set_active|publish_content_publish/);
  await agentPluginActivations.setAgentPluginActivation({ workspaceRoot: layout.forWorkspace({ workspaceId }).root,
    pluginId: result.output.pluginId, enabled: false, actor: 'theme-owner' });
  assert.equal((await call({ input })).status, 'denied', 'the existing tool must recheck activation without a restart');
});

test('installed conversion guidance finishes editable and static branches with their actual preview targets', async t => {
  const { call } = await installedTheme({ t });
  const result = await call({ input: {} });
  assert.equal(result.status, 'completed');
  const skill = result.output.guidance;
  const finish = skill.slice(skill.indexOf('## B4 — Finish either branch'), skill.indexOf('# Part C — Match a reference'))
    .replace(/\s+/g, ' ');
  assert.match(finish, /Editable branch.*content_post_preview.*entry ID/);
  assert.match(finish, /Static branch.*no CMS Page rows.*web_screenshot_page.*themeId.*sitePath/);
  assert.match(finish, /viewportSize.*savedFiles.*warnings/);
  assert.match(finish, /host\/theme-screenshot-qa\.md/);
  assert.match(finish, /unsupported widths.*unverified/);
  assert.match(finish, /Explicit draft\/preview requests prevail/);
});

test('the theme package ships its v2 contract and teaches native tool authoring', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const packed = await packAgentPluginDirectory({ sourceDir: root });
  assert.ok(packed.files.includes('skills/tovu-theme/references/theme-v2-contract.md'));
  assert.ok(packed.files.includes('skills/tovu-theme/references/kuinetic-worked-example.md'));
  assert.ok(packed.files.includes('skills/tovu-theme/references/motion.md'));
  const skill = await readFile(path.join(root, 'skills/tovu-theme/SKILL.md'), 'utf8');
  assert.match(skill, /theme_duplicate \{ sourceThemeId, newName, mode: "structure-only", activate: false \}/);
  assert.match(skill, /theme_set_page_published/);
  assert.match(skill, /theme_import_local_file/);
  assert.match(skill, /theme_import_file_from_url/);
  assert.match(skill, /apiVersion 2/);
  assert.match(skill, /Inventory first[\s\S]*Before building or re-uploading[\s\S]*library_list[\s\S]*content_read\.media_asset[\s\S]*fs_list_files[\s\S]*Reuse existing assets by slug/);
  assert.doesNotMatch(skill, /\bmedia_list_assets\b/);
  assert.match(skill, /never.*Bash|Never.*Bash/);
  assert.match(skill, /theme list\/read\/search → theme_list_files \/ theme_read_file \(find, startLine, lineCount\)/);
  assert.match(skill, /site\/handoff\/plugin text → fs_list_files \/ fs_read_file/);
  assert.match(skill, /page HTML\/localhost routes → fetch_published_page \(site path, never curl\)/);
  assert.match(skill, /picked-folder copies → files_copy/);
  assert.match(skill, /images → media_view_image/);
  assert.match(skill, /documents → library_list \/ library_read \(text only; PDFs are download-only, so PDF inspection is a Tool gap\)/);
  assert.match(skill, /After ONE "Operation not permitted" or permission refusal, do not retry the same kind of command/);
  assert.match(skill, /even with another shell, flags or path spelling/);
  assert.match(skill, /Switch to the mapped tool; otherwise stop and tell the owner in one line: `Tool gap:/);
  assert.match(skill, /Native fallback gaps are recorded automatically; tool_gaps_list reads that audit/);
  assert.match(skill, /Shell is only for genuine tool gaps: literal paths inside granted roots, no paths computed at run time/);
  assert.match(skill, /no ~\/\.claude\/tool-results or other CLI spill-file reads/);
  assert.match(skill, /Applies to every agent CLI/);
  // Owner 2026-11-04: site agents kept "fixing" the preview bar per theme; it is host-owned.
  assert.match(skill, /`\.tovu-theme-preview-host`[^\n]*host-owned[^\n]*Never restyle, re-position[^\n]*shadow root[^\n]*--tovu-theme-preview-height/);
  assert.deepEqual(JSON.parse(await readFile(path.join(root, 'mcp.json'), 'utf8')).mcpServers, {});
});
