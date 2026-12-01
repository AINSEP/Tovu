import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

const overlayRoot = path.resolve(import.meta.dirname, '../../../../../../../content/agent-plugin-overlays');

/** `## ` headings outside fences, whole fenced blocks, and embed-marker lines anywhere. */
function sections(text: string): { headings: string[]; blocks: string[] } {
  const headings: string[] = [];
  const blocks: string[] = [];
  let fence: string[] | undefined;
  for (const line of text.split('\n')) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      if (fence === undefined) fence = [line];
      else { fence.push(line); blocks.push(fence.join('\n')); fence = undefined; }
      continue;
    }
    if (fence !== undefined) fence.push(line);
    else if (line.startsWith('## ')) headings.push(line);
    if (line.includes('data-embed-config=')) blocks.push(line.trim());
  }
  return { headings, blocks };
}

const repeats = (items: string[]) => items.filter((item, index) => items.indexOf(item) !== index);

// The one deliberate repeat: github's actions host operations list the latest-run request once
// before the dispatch and once to poll after it, as the combine skill's references/actions.md did
// ("One more comparison, already paid for" / "Follow the run").
const intendedRepeat = (pluginId: string, block: string) => pluginId === 'github' && block.includes('/runs?per_page=1"');

// A merge once left a plugin overlay with its member steps, troubleshooting and embed
// block twice; the assistant read both copies ahead of the plugin's own skill.
function overlayFailures({ root }: { root: string }, _optional: Record<string, never> = {}): string[] {
  const plugins = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  assert.ok(plugins.length > 0);
  return plugins.flatMap(pluginId => {
    let text: string;
    try { text = readFileSync(path.join(root, pluginId, 'GUIDANCE.md'), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    const { headings, blocks } = sections(text);
    const repeatedBlocks = repeats(blocks).filter(block => !intendedRepeat(pluginId, block));
    return [...repeats(headings), ...repeatedBlocks].map(item => `${pluginId}: ${item.split('\n')[0]}`);
  });
}

async function temporaryOverlays({ t }: { t: TestContext }, _optional: Record<string, never> = {}): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'tovu-overlay-scan-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('no overlay GUIDANCE.md repeats a ## heading or a fenced/embed block', () => {
  assert.deepEqual(overlayFailures({ root: overlayRoot }), []);
});

// Positive controls keep the scanner from silently hiding the duplication it guards against.
test('overlay scan reports repeated headings, fences and embeds while ignoring headings inside fences', async t => {
  const root = await temporaryOverlays({ t });
  await mkdir(path.join(root, 'notes'));
  const block = '```text\n## Inside fence\n```';
  const embed = '<div data-embed-config="notes"></div>';
  await writeFile(path.join(root, 'notes', 'GUIDANCE.md'), [
    '## Instructions', '## Instructions', block, block, embed, embed,
  ].join('\n'));
  assert.deepEqual(overlayFailures({ root }), [
    'notes: ## Instructions', 'notes: ```text', `notes: ${embed}`,
  ]);
});

test('overlay scan permits only the GitHub polling repeat and skips folders without guidance', async t => {
  const root = await temporaryOverlays({ t });
  const block = '~~~sh\ncurl "https://api.github.com/repos/acme/site/actions/runs?per_page=1"\n~~~';
  for (const pluginId of ['github', 'other', 'empty']) await mkdir(path.join(root, pluginId));
  await writeFile(path.join(root, 'README.md'), 'not a plugin');
  for (const pluginId of ['github', 'other']) {
    await writeFile(path.join(root, pluginId, 'GUIDANCE.md'), `${block}\n${block}`);
  }
  assert.deepEqual(overlayFailures({ root }), ['other: ~~~sh']);
  const ordinary = '```sh\necho not-a-poll\n```';
  await writeFile(path.join(root, 'github', 'GUIDANCE.md'), `${ordinary}\n${ordinary}`);
  assert.deepEqual(overlayFailures({ root }).sort(), ['github: ```sh', 'other: ~~~sh']);
});

test('overlay scan propagates guidance read failures other than a missing file', async t => {
  const root = await temporaryOverlays({ t });
  await mkdir(path.join(root, 'broken', 'GUIDANCE.md'), { recursive: true });
  assert.throws(() => overlayFailures({ root }), { code: 'EISDIR' });
});
