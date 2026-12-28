import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { RETIRED_READ_TOOL_TO_CARD } from '../../../../apps/website/src/assistant/content-read-tool.ts';
import { nativeToolMetadata } from '../../../../apps/website/src/contracts/core/tool-metadata/index.ts';

/**
 * @file Tovu's overlay for the portable `site-import` plugin (now `@jini-ai/agent-plugins/site-import`).
 * The plugin names jobs; this overlay names Tovu's tools for them, so the tool-name drift guard
 * that lived in `bundled-site-import-package.unit.test.ts` runs here, on the overlay text: a
 * renamed or removed tool would leave the guidance telling every agent to call something that does
 * not exist, and nothing else would notice (this is markdown, not code).
 */

const overlayRoot = path.resolve(import.meta.dirname, '..');
const contentRoot = path.resolve(overlayRoot, '../../agent-plugins');

async function overlayTexts() {
  const texts = [{ name: 'GUIDANCE.md', text: await readFile(path.join(overlayRoot, 'GUIDANCE.md'), 'utf8') }];
  for (const name of (await readdir(path.join(overlayRoot, 'host'))).sort()) {
    texts.push({ name: `host/${name}`, text: await readFile(path.join(overlayRoot, 'host', name), 'utf8') });
  }
  return texts;
}

/** Snake_case identifiers (and `content_read.<resource>` cards) opening a backtick span, alone or
 *  as a `tool_name {` call, plus the same call shapes inside fenced examples. */
function citedToolIds(markdown) {
  const ids = new Set();
  const toolId = String.raw`[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?:\.[a-z0-9_]+)?`;
  for (const match of markdown.matchAll(new RegExp(String.raw`\`(${toolId})(?=\`| \{|\()`, 'g'))) ids.add(match[1]);
  for (const match of markdown.matchAll(new RegExp(String.raw`^\s*(${toolId}) \{`, 'gm'))) ids.add(match[1]);
  return ids;
}

test('supporting files follow the overlay naming rule the guidance reader enforces', async () => {
  const names = await readdir(path.join(overlayRoot, 'host'));
  assert.ok(names.length > 0);
  for (const name of names) assert.match(`host/${name}`, /^host\/[a-z0-9-]+\.md$/);
});

test('every tool the overlay cites is a served native tool or a per-plugin tool', async () => {
  const declared = new Set(Object.keys(nativeToolMetadata.byId));
  const unknown = [];
  let cited = 0;
  for (const { name, text } of await overlayTexts()) {
    const ids = citedToolIds(text);
    cited += ids.size;
    for (const id of ids) {
      const replacement = RETIRED_READ_TOOL_TO_CARD.get(id);
      if (replacement) unknown.push(`${name}: ${id} (retired — use ${replacement})`);
      else if (!declared.has(id) && !/^agent_plugin_[a-z0-9_]+$/.test(id)) unknown.push(`${name}: ${id}`);
    }
  }
  assert.ok(cited >= 25, `expected the overlay to cite Tovu's tools by name, found ${cited}`);
  assert.deepEqual(unknown, [], 'the overlay tells agents to call tools that do not exist');
});

// Open bug (plan v2 §12): site-import read its references with `fs_read_file` root `repo`, which
// site agents are refused (site-file-request.ts:40). References ride the plugin payload now.
test('the overlay reads references through the plugin tool, never the refused repo root', async () => {
  for (const { name, text } of await overlayTexts()) {
    assert.doesNotMatch(text, /fs_read_file|root `repo`|content\/agent-plugins\//, name);
  }
  const guidance = (await overlayTexts())[0].text;
  assert.match(guidance, /`load_agent_plugin`, `pluginId: "site-import"`[^]*?`file: "references\/<file>"`/);
  assert.match(guidance, /`file: "host\/content-mapping\.md"`/);
});

test('Tovu-only routing lives here: backups and share links go to site_import_backup', async () => {
  const guidance = (await overlayTexts())[0].text;
  assert.match(guidance, /`\.tovu\.zip`[^]*`\/_share\/…`[^]*`site_import_backup`/);
  assert.match(guidance, /Never crawl a ZIP or write its content\s+into the current site/);
});

test('the capability hand-off resolves to the Tovu plugins that provide it', async () => {
  const guidance = (await overlayTexts())[0].text;
  const theme = JSON.parse(await readFile(path.join(contentRoot, 'tovu-theme/plugin.json'), 'utf8'));
  assert.ok(theme.extensions.jini.provides.includes('theme-authoring'));
  // r62t-howto W9: the hand-off names the providing plugins by ID through `load_agent_plugin`.
  assert.match(guidance, /hand theme work to Tovu Theme Part C/);
  assert.match(guidance, /`pluginId: "tovu-theme"` for whole-site theme work/);
  assert.match(guidance, /`pluginId: "ui-ux-design"`, `skill: "ui-ux-design"` before designing/);
});

test('the final / check names the published and live readers', async () => {
  const guidance = (await overlayTexts())[0].text;
  assert.match(guidance, /Check `\/` only after the agreed switch\. `fetch_published_page` checks the local copy/);
  assert.match(guidance, /`fetch_live_url` only reads THIS site's own published copy/);
});

const squash = (text) => text.replace(/\s+/g, ' ');

test('the public-URL order is survey, stage, verify the draft, one cutover card, then / only after the switch', async () => {
  const guidance = squash((await overlayTexts())[0].text);
  const steps = [
    'Survey and classify read-only',
    'stage away from the live homepage',
    'verify the draft',
    'show the one existing cutover card',
    'Leave `/` alone without the approved switch',
  ].map((step) => guidance.indexOf(step));
  assert.ok(steps.every((at) => at >= 0), `every step of the public-URL order is named: ${steps}`);
  assert.deepEqual([...steps].sort((a, b) => a - b), steps, 'the public-URL order is explicit');
  assert.match(guidance, /homepage address or replacement, menu placement, theme switch and publication actions/);
  assert.match(guidance, /\| Read a page's HTML and version \| `pages_read_html \{ id \}`/, 'pages_read_html is in the tool table');
  assert.match(guidance, /`content_post_preview \{ id \}`/, 'draft preview names the entry id');
  assert.match(guidance, /`themeId`[^|]*inactive theme[^|]*not `content_post_preview`/, 'themeId is for screenshots only');
});

test('the layout write contract is versioned and counts only written:true', async () => {
  const mapping = squash((await overlayTexts()).find(({ name }) => name === 'host/content-mapping.md').text);
  assert.match(mapping, /create the draft with no body\. Read it with `pages_read_html \{ id \}`, then call `pages_write_html \{ id, html, expectedVersion \}` using the returned `version`/);
  assert.match(mapping, /count the page only when that item has `ok: true` and `result\.written === true`/);
  assert.match(mapping, /Report `written: false` and tool errors as not imported\. Re-read and reconcile before retrying\. Report warnings separately/);
  assert.doesNotMatch(mapping, /pages_write_html \{ id, html \}/);
  assert.match(mapping, /before forming the cutover proposal[^.]*without starting the public crawl/);
});

test('the draft is previewed by entry id before the approved / check', async () => {
  const guidance = squash((await overlayTexts())[0].text);
  const preview = guidance.indexOf('`content_post_preview { id }`');
  const check = guidance.indexOf('Check `/` only after the agreed switch');
  assert.ok(preview >= 0 && check > preview, 'preview by entry id comes before the approved / check');
});

test('the overlay is vendor-neutral: no model or vendor names', async () => {
  for (const { name, text } of await overlayTexts()) {
    assert.doesNotMatch(text, /\b(Claude|Anthropic|Codex|OpenAI|GPT|Gemini|Copilot)\b/, name);
  }
});

test('an import never takes over a same-named menu it did not create', async () => {
  const mapping = await readFile(new URL('../host/content-mapping.md', import.meta.url), 'utf8');
  assert.match(mapping, /matching menu slug or title is not provenance[\s\S]*only when a prior import of this source created it[\s\S]*otherwise create the imported menu under a free slug/);
});
