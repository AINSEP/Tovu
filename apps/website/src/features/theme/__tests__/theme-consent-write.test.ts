import { getThemesAgentToolCatalog } from '../agent-tools.js';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { renderBanner } from '@jini-ai/cookie-consent/render';
import { ToolInputError } from '@jini-ai/core';
import { JSDOM, ResourceLoader, VirtualConsole } from 'jsdom';
import { TOKEN_STYLESHEET_SENTINEL } from '../static-asset-contract.js';
import { renderStaticPage } from '../static-render.js';
import { edit, themeBatchFixture } from './theme-batch-fixture.js';

test('all optional categories denied: a raw copy cannot bypass a declared tracker in the rendered theme', async t => {
  const tracker = 'https://www.googletagmanager.com/gtm.js?id=GTM-1';
  const f = themeBatchFixture(t, { files: { 'tokens.json': '{}' } });
  const page = { themeId: 'copy', path: 'pages/index.html' };
  const local = '<script>document.body.dataset.ready = "yes"</script>';
  const content = `<!doctype html><head>${TOKEN_STYLESHEET_SENTINEL}</head><body>${local}</body>`;
  await f.run('theme_write_file', { ...page, content });
  const manifest = JSON.parse(f.read('theme.json'));
  manifest.scripts = [{ src: tracker, consent: ['analytics'] }];
  await f.run('theme_write_file', { themeId: 'copy', path: 'theme.json', content: JSON.stringify(manifest) });
  await assert.rejects(f.run('theme_write_file', {
    ...page, content: content.replace('</body>', `<script src="${tracker}"></script></body>`),
  }), ToolInputError);

  const theme = f.deps.themes[0];
  const html = renderStaticPage({ theme, pageId: 'index' });
  assert.ok(html && html.includes(local));
  const { head, body } = renderBanner({ mode: 'jini', copy: {},
    client: { contract: 1, policy: 'test', regionMode: 'opt-in', scripts: theme.manifest.scripts } });
  // Observe real script requests without making a network connection.
  const requests: string[] = [];
  class Offline extends ResourceLoader {
    override fetch(url: string) { requests.push(url); return null; }
  }
  const errors: Error[] = [];
  const dom = new JSDOM(html.replace('</head>', head + '</head>').replace('</body>', body + '</body>'), {
    url: 'https://site.test/', runScripts: 'dangerously', resources: new Offline(),
    virtualConsole: new VirtualConsole().on('jsdomError', error => errors.push(error)),
  });
  t.after(() => dom.window.close());
  dom.window.fetch = async () => assert.fail('unexpected network call');
  for (const asset of ['client.min.js', 'extensions.min.js']) {
    dom.window.eval(readFileSync(new URL(import.meta.resolve(`@jini-ai/cookie-consent/${asset}`)), 'utf8'));
  }
  const api = dom.window.jiniConsent;
  assert.ok(api);
  const { allowed } = await api.set({ action: 'reject' });
  assert.equal(allowed.analytics || allowed.functional || allowed.marketing, false);
  assert.equal(requests.includes(tracker), false);
  assert.equal(dom.window.document.body.dataset.ready, 'yes');
  assert.deepEqual(errors, []);
  await api.set({ action: 'accept' });
  assert.deepEqual(requests.filter(url => url === tracker), [tracker]);
});

test('a refused write gives safe declaration guidance and leaves no file revision', async t => {
  const f = themeBatchFixture(t, { files: { 'nav.html': 'original' } });
  const content = '<SCRIPT SRC="https://user:secret@cdn.example/widget.js?key=private"></SCRIPT>';
  await assert.rejects(f.run('theme_write_file', { themeId: 'copy', path: 'nav.html', content }), error => {
    assert.ok(error instanceof ToolInputError);
    assert.match(error.message, /<script>.*theme\.json.*scripts.*consent/i);
    assert.doesNotMatch(error.message, /secret|private/);
    return true;
  });
  assert.equal(f.read('nav.html'), 'original');
  assert.equal(existsSync(join(f.themeDir, '.trash')), false);
});

test('edits check the resulting source, including protocol-relative frames split across the edit', async t => {
  const source = '<iframe src="/player"></iframe>';
  const f = themeBatchFixture(t, { files: { 'home.liquid': source } });
  await assert.rejects(f.run('theme_edit_file', edit('home.liquid', 'player', '/video.example/player')), /<iframe>.*embed/i);
  assert.equal(f.read('home.liquid'), source);
  assert.equal(existsSync(join(f.themeDir, '.trash')), false);
});

test('other markup extensions reject browser-resolved external sources before creation', async t => {
  const f = themeBatchFixture(t, { files: {} });
  for (const [path, src] of [['a.hbs', '&#47;&#47;outside.test/x'], ['b.HANDLEBARS', '/\\outside.test/x'], ['c.htm', 'https://outside.test/x']]) {
    await assert.rejects(f.run('theme_write_file', { themeId: 'copy', path, content: `<script src="${src}"></script>` }), ToolInputError);
    assert.equal(existsSync(join(f.themeDir, path)), false);
  }
});

test('an external base or SVG script link can also load a third-party script', async t => {
  const f = themeBatchFixture(t, { files: {} });
  for (const content of [
    '<base href="https://cdn.example/"><script src="widget.js"></script>',
    '<svg><script xlink:href="//cdn.example/widget.js"></script></svg>',
  ]) {
    await assert.rejects(f.run('theme_write_file', { themeId: 'copy', path: 'nav.html', content }), /<script>.*theme\.json/);
  }
});

test('local assets, inline code, inert examples and non-markup files survive byte for byte', async t => {
  const f = themeBatchFixture(t, { files: {} });
  const frame = '<iframe src="//outside.test/x"></iframe>';
  const content = `<!--${frame}--><template>${frame}</template><script>const example = '${frame}'</script>` +
    '<script src="../js/menu.js"></script><script src="data:text/javascript,void(0)"></script><iframe src="/preview"></iframe>';
  for (const [path, text] of [['nav.html', content], ['main.js', `const example = '${frame}'`]]) {
    const result = await f.run('theme_write_file', { themeId: 'copy', path, content: text }) as { warning?: string };
    assert.equal(f.read(path), text);
    if (path.endsWith('.html')) assert.match(result.warning ?? '', /load without asking visitors for cookie consent/);
    else assert.equal(result.warning, undefined);
  }
});

test('a raw embed in a later full write fails batch validation before the first replacement', async t => {
  const f = themeBatchFixture(t, { files: { 'nav.html': 'original' } });
  await assert.rejects(f.run('theme_write_file', { items: [
    { themeId: 'copy', path: 'nav.html', content: 'changed' },
    { themeId: 'copy', path: 'footer.html', content: '<iframe src="//video.example/watch"></iframe>' },
  ] }), /<iframe>.*embed/i);
  assert.equal(f.read('nav.html'), 'original');
});

test('a batch attaches the consent notice to the item with allowed inline code', async t => {
  const f = themeBatchFixture(t, { files: { 'nav.html': 'original' } });
  const content = '<script>const ready = true;</script>';
  const result = await f.run('theme_write_file', { items: [
    { themeId: 'copy', path: 'nav.html', content: 'changed' },
    { themeId: 'copy', path: 'footer.html', content },
  ] }) as { results: Array<{ ok: boolean; result: { warning?: string } }> };
  assert.equal(f.read('nav.html'), 'changed');
  assert.equal(f.read('footer.html'), content);
  assert.deepEqual(result.results.map(item => item.ok), [true, true]);
  assert.equal(result.results[0]?.result.warning, undefined);
  assert.match(result.results[1]?.result.warning ?? '', /load without asking visitors for cookie consent/);
});

test('both authoring tools explain when the server supplies the consent loader', () => {
  const tools = getThemesAgentToolCatalog();
  for (const name of ['theme_write_file', 'theme_edit_file']) {
    const tool = tools.find(candidate => candidate.name === name);
    assert.ok(tool, "The theme consent tool is registered");
    assert.match(tool.description, /when consent is enabled, the server adds the consent loader/i);
  }
});
