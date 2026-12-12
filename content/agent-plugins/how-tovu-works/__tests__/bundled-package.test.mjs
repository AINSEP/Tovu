import { parseAgentPluginManifest } from '@jini-ai/agent-plugins/manifest';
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

test('seeding exposes both skills through the installed plugin guidance tool', async (t) => {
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
  assert.deepEqual(source.skills.map(skill => skill.name).sort(), ['build-agent-plugin', 'how-tovu-works']);
  assert.equal(source.archiveDigest, outcome.archiveDigest);
  const authoring = source.skills.find(skill => skill.name === 'build-agent-plugin');
  assert.match(authoring.markdown, /kind:"plugin-provider"/);
  assert.match(authoring.markdown, /Never use Bash/);
  // Why: a client's uploaded image became widget instances, leaving the page editor's HTML and
  // Interactive tabs blank; the skill must say designed pages live in page HTML and are pages, not posts.
  const guidance = source.skills.find(skill => skill.name === 'how-tovu-works');
  assert.match(guidance.markdown, /put the full layout in the page's HTML/);
  assert.match(guidance.markdown, /never make widgets the page's main content/);
  assert.match(guidance.markdown, /A post is a dated article/);
  assert.match(guidance.markdown, /When unsure, use a page/);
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

test('the playbook has its three sections and stays within the injection budget', async () => {
  const body = await readPlaybookBody();
  for (const heading of ['How Tovu works', 'Routing', 'Pitfalls']) section(body, heading);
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
  assert.match(playbook, /## Routing/);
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

for (const disabled of [false, true]) {
  test(`seeding 0.2.1 over unflagged 0.2.0 retains the previous revision and stays ${disabled ? 'disabled' : 'enabled'}`, async (t) => {
    const siteDir = await mkdtemp(path.join(tmpdir(), 'playbook-upgrade-'));
    t.after(() => forceRemove(siteDir));
    const layout = resolveAgentPluginLayout({ siteDir, env: {} });
    const lifecycle = createTovuAgentPluginLifecycle({ layout });
    const workspaceId = 'workspace-local';
    const workspaceRoot = layout.forWorkspace({ workspaceId }).root;
    const pluginId = 'how-tovu-works';
    const sourceRoot = path.join(siteDir, 'bundled');
    const bundle = path.join(sourceRoot, pluginId);
    await cp(packageRoot, bundle, { recursive: true });
    const filename = path.join(bundle, 'plugin.json');
    const original = await readFile(filename, 'utf8');
    const legacy = JSON.parse(original);
    legacy.version = '0.2.0';
    delete legacy.extensions.jini.alwaysLoaded;
    const oldBytes = JSON.stringify(legacy);
    await writeFile(filename, oldBytes);
    const first = await lifecycle.seedBundledAgentPlugins({ layout, workspaceId, sourceRoot });
    const old = first.outcomes.find(item => item.pluginId === pluginId);
    assert.equal(old?.status, 'seeded');
    if (disabled) await lifecycle.setAgentPluginActivation({ workspaceRoot, pluginId, enabled: false, actor: 'owner' });

    await writeFile(filename, original);
    const second = await lifecycle.seedBundledAgentPlugins({ layout, workspaceId, sourceRoot });
    const current = second.outcomes.find(item => item.pluginId === pluginId);
    assert.equal(current?.status, 'seeded');
    assert.equal(second.ledgerFailure, undefined);
    const installed = await lifecycle.listInstalledPlugins({ workspaceRoot });
    const previous = installed.find(plugin => plugin.archiveDigest === old.archiveDigest);
    assert.ok(previous);
    assert.equal(await lifecycle.readTrustedPluginFile({ plugin: previous, filename: 'plugin.json' }), oldBytes);
    const bundled = await lifecycle.readBundledAgentPluginDigests({ workspaceRoot });
    const selected = lifecycle.preferBundledAgentPluginDigests(installed, bundled).filter(plugin => plugin.pluginId === pluginId);
    assert.deepEqual(selected.map(plugin => plugin.archiveDigest), [current.archiveDigest]);
    const value = JSON.parse(await lifecycle.readTrustedPluginFile({ plugin: selected[0], filename: 'plugin.json' }));
    const parsed = parseAgentPluginManifest({ value });
    assert.equal(parsed.ok, true);
    assert.equal(parsed.manifest.version, '0.2.1');
    assert.equal(parsed.manifest.alwaysLoaded, true);
    assert.notEqual(current.archiveDigest, old.archiveDigest);

    const sources = await loadInstalledAgentPluginToolSources(hostToolContext({ workspaceId, agentPluginLayout: layout }));
    const source = sources.find(item => item.pluginId === pluginId);
    if (disabled) {
      assert.equal(source, undefined);
      return;
    }
    assert.equal(source?.archiveDigest, current.archiveDigest);
    assert.match(source.skills.find(skill => skill.name === pluginId).markdown, /## Routing/);
  });
}
