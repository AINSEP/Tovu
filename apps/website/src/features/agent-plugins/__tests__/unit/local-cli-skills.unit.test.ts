/** Skills installed for local agent CLIs (Codex, Claude Code) are findable and loadable as read-only guidance, locally only. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ToolRegistration } from '@jini-ai/core';
import { resolveAgentPluginLayout } from '../../layout.js';
import { withLocalCliSkillLoad } from '../../local-cli-skills.js';
import { buildAgentPluginSearchRegistrations } from '../../tool-registrations.js';

function fixtureHome(t: test.TestContext) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tovu-cli-skills-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const skill = (rel: string, body: string) => {
    fs.mkdirSync(path.join(home, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), body);
  };
  skill('.codex/plugins/cache/ainsep-local/ainsep-browser/0.5.0/skills/ainsep-browser/SKILL.md', '---\nname: ainsep-browser\ndescription: OLD text\n---\nOLD BODY');
  skill('.codex/plugins/cache/ainsep-local/ainsep-browser/0.6.0/skills/ainsep-browser/SKILL.md', '---\nname: ainsep-browser\ndescription: Drive shared Chrome tabs with AINSEP.\n---\n# AINSEP\nUse tabs.');
  skill('.codex/plugins/cache/ainsep-local/ainsep-browser/0.6.0/skills/ainsep-browser/references/tabs.md', 'tab notes');
  skill('.claude/plugins/cache/market/superpowers/2.0.0/skills/brainstorming/SKILL.md', '---\nname: brainstorming\ndescription: Explore intent before building.\n---\nThink first.');
  skill('.claude/skills/pdf-tricks/SKILL.md', '---\nname: pdf-tricks\ndescription: >\n  Work with PDF files\n  quickly.\n---\nPDF body');
  return home;
}

async function search(home: string, env: NodeJS.ProcessEnv, query: string) {
  const layout = resolveAgentPluginLayout({ siteDir: path.join(home, 'site') });
  const [registration] = buildAgentPluginSearchRegistrations({ workspaceId: 'ws', agentPluginLayout: layout,
    authorize: async () => ({ allowed: true, reason: 'matched' }) } as never, { localCli: { homeDir: home, env } });
  const page = await registration?.handler({ input: { query }, principal: { id: 'admin-1' } } as never) as { matches: { pluginId: string; description: string; enabled: boolean }[] };
  return page.matches;
}

const baseLoad: ToolRegistration = { descriptor: { id: 'load_agent_plugin', description: 'x', inputSchema: {} }, handler: async () => ({ status: 'missing' }) } as never;
const load = (home: string, env: NodeJS.ProcessEnv, input: unknown) =>
  withLocalCliSkillLoad(baseLoad, { homeDir: home, env }).handler({ input, principal: { id: 'p' }, run: { id: 'r' } } as never, {} as never) as Promise<Record<string, unknown>>;

test('search finds a Codex skill (newest version only) and marks where it comes from', async t => {
  const home = fixtureHome(t);
  const matches = await search(home, {}, 'AINSEP browser tabs');
  const hit = matches.find(match => match.pluginId === 'codex:ainsep-browser:ainsep-browser');
  assert.ok(hit);
  assert.match(hit.description, /^codex skill/i);
  assert.match(hit.description, /AINSEP/);
  assert.equal(matches.filter(match => match.pluginId.startsWith('codex:ainsep-browser')).length, 1);
  const ids = (await search(home, {}, '')).map(match => match.pluginId);
  assert.ok(ids.includes('claude-code:superpowers:brainstorming'));
  assert.ok(ids.includes('claude-code:user-skills:pdf-tricks'));
});

test('search and load use the newest cached plugin across marketplaces', async t => {
  const home = fixtureHome(t);
  const cache = path.join(home, '.codex', 'plugins', 'cache');
  for (const [market, version, guidance] of [
    ['alpha', '2.0.0', 'Current layout guidance'],
    ['zeta', '1.0.0', 'Earlier layout guidance'],
  ] as const) {
    const skillDir = path.join(cache, market, 'layout-helper', version, 'skills', 'layout');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), `---\ndescription: ${guidance}\n---\n${guidance}`);
  }

  const match = (await search(home, {}, 'layout')).find(({ pluginId }) => pluginId === 'codex:layout-helper:layout');
  assert.match(match?.description ?? '', /Current layout guidance/, 'search should describe the newest cache entry');
  const loaded = await load(home, {}, { pluginId: 'codex:layout-helper:layout' });
  assert.match(String(loaded.guidance), /Current layout guidance/, 'load should read the same version found by search');
});

test('hosted Tovu never lists or loads local CLI skills', async t => {
  const home = fixtureHome(t);
  assert.deepEqual((await search(home, { TOVU_HOSTED: '1' }, '')).map(match => match.pluginId), []);
  assert.equal((await load(home, { TOVU_HOSTED: '1' }, { pluginId: 'codex:ainsep-browser:ainsep-browser' })).status, 'missing');
});

test('load returns the SKILL.md as read-only guidance, plus a supporting file on request', async t => {
  const home = fixtureHome(t);
  const loaded = await load(home, {}, { pluginId: 'codex:ainsep-browser:ainsep-browser' });
  assert.equal(loaded.status, 'loaded');
  assert.match(String(loaded.guidance), /# AINSEP\nUse tabs\./);
  assert.doesNotMatch(String(loaded.guidance), /OLD BODY/);
  assert.equal(loaded.source, 'codex');
  assert.match(String(loaded.note), /read-only.*not authorize/is);
  assert.equal((await load(home, {}, { pluginId: 'codex:ainsep-browser:ainsep-browser', file: 'references/tabs.md' })).guidance, 'tab notes');
  assert.equal((await load(home, {}, { pluginId: 'claude-code:user-skills:pdf-tricks' })).status, 'loaded');
});

test('load refuses a file outside the skill folder and unknown local ids; other ids pass through', async t => {
  const home = fixtureHome(t);
  fs.writeFileSync(path.join(home, 'secret.txt'), 'nope');
  const escaped = await load(home, {}, { pluginId: 'codex:ainsep-browser:ainsep-browser', file: '../../../../../../../../../secret.txt' });
  assert.equal(escaped.status, 'unavailable');
  assert.doesNotMatch(JSON.stringify(escaped), /nope/);
  assert.equal((await load(home, {}, { pluginId: 'codex:nope:nope' })).status, 'missing');
  assert.equal((await load(home, {}, { pluginId: 'site-compliance' })).status, 'missing');
});
