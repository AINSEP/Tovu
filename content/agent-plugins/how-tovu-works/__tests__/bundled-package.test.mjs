import { loadInstalledAgentPluginToolSources } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { hostToolContext } from "../../../../apps/website/src/features/agent-plugins/__tests__/fixtures/host-tool-context.ts";
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createTovuAgentPluginLifecycle, resolveAgentPluginRefs } from '../../../../apps/website/src/features/agent-plugins/lifecycle.ts';
import { PLAYBOOK_MAX_BYTES, PLAYBOOK_POINTER, readPlaybook } from '../../../../apps/website/src/assistant/playbook.ts';
import { resolveAgentPluginLayout } from '../../../../apps/website/src/features/agent-plugins/layout.ts';

import { forceRemove } from '../../../../apps/website/src/features/agent-plugins/__tests__/fixtures/force-remove.ts';

const packageRoot = path.resolve(import.meta.dirname, '..');

test('seeding exposes the skills through the installed plugin guidance tool', async (t) => {
  const siteDir = await mkdtemp(path.join(tmpdir(), 'plugin-authoring-'));
  t.after(() => forceRemove(siteDir));
  const sourceRoot = path.join(siteDir, 'bundled');
  await cp(packageRoot, path.join(sourceRoot, 'how-tovu-works'), { recursive: true });
  const layout = resolveAgentPluginLayout({ siteDir, env: {} });
  const lifecycle = createTovuAgentPluginLifecycle({ layout });
  const seeded = await lifecycle.seedBundledAgentPlugins({ layout, workspaceId: 'workspace-local', sourceRoot });
  const outcome = seeded.outcomes.find(item => item.pluginId === 'how-tovu-works');
  assert.equal(outcome?.status, 'seeded');
  assert.equal(seeded.ledgerFailure, undefined);
  const sources = await loadInstalledAgentPluginToolSources(hostToolContext({ workspaceId: 'workspace-local', agentPluginLayout: layout }));
  const source = sources.find(item => item.pluginId === 'how-tovu-works');
  assert.ok(source);
  assert.equal(source.id, 'agent_plugin_how_tovu_works');
  assert.equal(source.defaultSkillName, 'how-tovu-works');
  assert.deepEqual(source.skills.map(skill => skill.name).sort(), ['build-agent-plugin', 'database-health', source.defaultSkillName]);
  const health = source.skills.find(skill => skill.name === 'database-health');
  assert.ok(health);
  assert.match(health.markdown, /database_get_health/);
  assert.match(health.markdown, /database_get_schema_state/);
  assert.match(health.markdown, /content_read\.database_pending_migration/);
  assert.match(health.markdown, /Keep the health check read-only/);
  assert.equal(source.archiveDigest, outcome.archiveDigest);
  const authoring = source.skills.find(skill => skill.name === 'build-agent-plugin');
  assert.match(authoring.markdown, /kind:"plugin-provider"/);
  assert.match(authoring.markdown, /Never use Bash/);
  // Why: a client's uploaded image became widget instances, leaving the page editor's HTML and
  // Interactive tabs blank; the skill must say designed pages live in page HTML and are pages, not posts.
  const guidance = source.skills.find(skill => skill.name === 'how-tovu-works');
  assert.match(guidance.markdown, /Load the `database-health` skill from this plugin/);
  // Why: tool failures reached owners as transport text such as "HTTP 400: BAD_REQUEST".
  assert.match(guidance.markdown, /never put HTTP statuses, error codes or tool names in a reply/);
  assert.match(guidance.markdown, /keeping any ERR- id/);
  assert.match(guidance.markdown, /put the full layout in the page's HTML/);
  assert.match(guidance.markdown, /never make widgets the page's main content/);
  assert.match(guidance.markdown, /A post is a dated article/);
  assert.match(guidance.markdown, /Download a private static ZIP[^\n]+site_export_static[^\n]+jobId/);
  assert.match(guidance.markdown, /When unsure, use a page/);
  assert.match(guidance.markdown, /create a new form, use a unique slug and create a separate definition/);
});

test('the site guide contributions point to packaged explanations', async () => {
  const guide = JSON.parse(await readFile(path.join(packageRoot, 'tovu-site-guide.json'), 'utf8'));
  assert.equal(guide.version, 1);
  assert.ok(guide.topics.length > 0);
  for (const topic of guide.topics) assert.ok(topic.id && topic.title);
});

test('the site guide says designed pages live in page HTML and complex layouts are pages, not posts', async () => {
  const guide = JSON.parse(await readFile(path.join(packageRoot, 'tovu-site-guide.json'), 'utf8'));
  const topic = id => guide.topics.find(item => item.id === id);
  const content = topic('how-tovu-works-content');
  assert.match(content.explanation, /put the full layout in the page's HTML/);
  assert.match(content.explanation, /A post is a dated article/);
  assert.match(content.explanation, /When unsure, use a page/);
  const widgets = topic('how-tovu-works-widgets');
  assert.doesNotMatch(widgets.summary, /compose pages/);
  assert.match(widgets.explanation, /never make widgets the page's main content/);
  assert.match(topic('how-tovu-works-themes').explanation, /put its layout in the page's HTML/);
});

// The default skill is the always-injected "How Tovu works" playbook (overlay-to-playbook plan,
// 2026-12-10): routing and pitfalls moved out of the system prompt, so its shape and size are pinned.
const PLAYBOOK_TARGET_BYTES = 6144;
async function readPlaybookBody() {
  const markdown = await readFile(path.join(packageRoot, 'skills', 'how-tovu-works', 'SKILL.md'), 'utf8');
  return markdown.replace(/^---\n[\s\S]*?\n---\n/, '');
}
function section(body, heading) {
  const start = body.indexOf(`## ${heading}\n`);
  assert.notEqual(start, -1, `section ${heading}`);
  const next = body.indexOf('\n## ', start + 1);
  return body.slice(start, next === -1 ? undefined : next);
}

test('the playbook has its four sections and stays within the injection budget', async () => {
  const frontmatter = (await readFile(path.join(packageRoot, 'skills', 'how-tovu-works', 'SKILL.md'), 'utf8')).split('---')[1];
  for (const term of ['local access', 'lock Tovu', 'MCP token', 'MCP 401', 'MCP 403']) assert.ok(frontmatter.includes(term), term);
  const body = await readPlaybookBody();
  for (const heading of ['How Tovu works', 'Local access', 'Routing', 'Pitfalls']) section(body, heading);
  assert.ok(Buffer.byteLength(body, 'utf8') <= PLAYBOOK_TARGET_BYTES, `body is ${Buffer.byteLength(body, 'utf8')} bytes`);
});

// The source-file check above misses what the resolver adds (Jini appends "User notes"), so the
// served prefix is measured too: over the cap, every run silently falls back to the pointer.
test('the seeded playbook resolves through the real resolver under the injection cap', async (t) => {
  const siteDir = await mkdtemp(path.join(tmpdir(), 'playbook-resolve-'));
  t.after(() => forceRemove(siteDir));
  const sourceRoot = path.join(siteDir, 'bundled');
  await cp(packageRoot, path.join(sourceRoot, 'how-tovu-works'), { recursive: true });
  const layout = resolveAgentPluginLayout({ siteDir, env: {} });
  const seeded = await createTovuAgentPluginLifecycle({ layout }).seedBundledAgentPlugins({ layout, workspaceId: 'workspace-local', sourceRoot });
  assert.equal(seeded.outcomes.find(item => item.pluginId === 'how-tovu-works')?.status, 'seeded');
  const playbook = await readPlaybook({ workspaceLayout: layout.forWorkspace({ workspaceId: 'workspace-local' }), resolve: resolveAgentPluginRefs });
  assert.notEqual(playbook, PLAYBOOK_POINTER);
  const access = section(playbook, 'Local access');
  assert.match(access, /Settings → Privacy → Local access/);
  assert.match(access, /Open trusts.*same.machine/);
  assert.match(access, /Locked.*shell.*bearer/);
  assert.match(access, /foreign browser/);
  assert.match(section(playbook, 'Routing'), /^\|.*MCP 401\/403.*URL.*port.*native.*bearer.*retry.*403.*structural/m);
  assert.ok(Buffer.byteLength(playbook, 'utf8') <= PLAYBOOK_MAX_BYTES, `resolved playbook is ${Buffer.byteLength(playbook, 'utf8')} bytes`);
});

test('every playbook pitfall carries its one-line Why', async () => {
  const lines = section(await readPlaybookBody(), 'Pitfalls').split('\n').filter(line => line.startsWith('- '));
  assert.ok(lines.length >= 10);
  for (const line of lines) assert.match(line, /Why: \S/, line);
});

test('the playbook routes each moved request to its tool', async () => {
  const routing = section(await readPlaybookBody(), 'Routing');
  for (const tool of ['publish_content_status', 'page.navigate', 'web_screenshot_page', 'assistant_render_ui',
    'chat_list_pending_attachments', 'credential_save', 'external_mcp_reauth_prompt']) {
    assert.ok(routing.split('\n').some(row => row.startsWith('|') && row.includes(`\`${tool}\``)), `routing row for ${tool}`);
  }
  // Decisions are routed by the "Ask through assistant_ask_choice" pitfall, not a table row.
  assert.match(section(await readPlaybookBody(), 'Pitfalls'), /Ask through `assistant_ask_choice`/);
});

test('the current revision seeds over an installed 0.1.1 and becomes the served guidance', async (t) => {
  const siteDir = await mkdtemp(path.join(tmpdir(), 'playbook-upgrade-'));
  t.after(() => forceRemove(siteDir));
  const manifest = JSON.parse(await readFile(path.join(packageRoot, 'plugin.json'), 'utf8'));
  assert.equal(manifest.version, '0.2.1');
  const layout = resolveAgentPluginLayout({ siteDir, env: {} });
  const lifecycle = createTovuAgentPluginLifecycle({ layout });
  const oldRoot = path.join(siteDir, 'old');
  await cp(packageRoot, path.join(oldRoot, 'how-tovu-works'), { recursive: true });
  await writeFile(path.join(oldRoot, 'how-tovu-works', 'plugin.json'), JSON.stringify({ ...manifest, version: '0.1.1' }));
  await writeFile(path.join(oldRoot, 'how-tovu-works', 'skills', 'how-tovu-works', 'SKILL.md'), '---\nname: how-tovu-works\ndescription: old\n---\n\nOld guide.\n');
  const first = await lifecycle.seedBundledAgentPlugins({ layout, workspaceId: 'workspace-local', sourceRoot: oldRoot });
  assert.equal(first.outcomes.find(item => item.pluginId === 'how-tovu-works')?.status, 'seeded');
  const newRoot = path.join(siteDir, 'new');
  await cp(packageRoot, path.join(newRoot, 'how-tovu-works'), { recursive: true });
  const second = await lifecycle.seedBundledAgentPlugins({ layout, workspaceId: 'workspace-local', sourceRoot: newRoot });
  const outcome = second.outcomes.find(item => item.pluginId === 'how-tovu-works');
  assert.equal(outcome?.status, 'seeded');
  const sources = await loadInstalledAgentPluginToolSources(hostToolContext({ workspaceId: 'workspace-local', agentPluginLayout: layout }));
  const source = sources.find(item => item.pluginId === 'how-tovu-works');
  assert.equal(source?.archiveDigest, outcome.archiveDigest);
  assert.match(source.skills.find(skill => skill.name === 'how-tovu-works').markdown, /## Routing/);
});
