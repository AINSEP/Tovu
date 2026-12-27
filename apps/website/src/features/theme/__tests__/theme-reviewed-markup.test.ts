import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { renderBanner } from '@jini-ai/cookie-consent/render';
import { JSDOM, ResourceLoader, VirtualConsole } from 'jsdom';
import { TOKEN_STYLESHEET_SENTINEL } from '../static-asset-contract.js';
import { renderStaticPage } from '../static-render.js';
import { edit, themeBatchFixture, type ThemeBatchFixture } from './theme-batch-fixture.js';

function approve(f: ThemeBatchFixture, toolId: string, input: unknown) {
  return f.run(toolId, input, { emitSurface: async () => f.answer('markup_review_response') });
}

test('direct script loads independently while declared script still waits for consent', async t => {
  const managed = 'https://cdn.example/managed.js';
  const raw = 'https://cdn.example/widget.js';
  const f = themeBatchFixture(t, { files: { 'tokens.json': '{}' } });
  const page = { themeId: 'copy', path: 'pages/index.html' };
  const local = '<script>document.body.dataset.ready = "yes"</script>';
  const content = `<!doctype html><head>${TOKEN_STYLESHEET_SENTINEL}</head><body>${local}</body>`;
  await approve(f, 'theme_write_file', { ...page, content });
  const manifest = JSON.parse(f.read('theme.json'));
  manifest.scripts = [{ src: managed, consent: ['analytics'] }];
  await f.run('theme_write_file', { themeId: 'copy', path: 'theme.json', content: JSON.stringify(manifest) });
  const updated = content.replace('</body>', `<script src="${raw}"></script></body>`);
  assertConsentWarning(await approve(f, 'theme_write_file', { ...page, content: updated }));
  assert.equal(f.read(page.path), updated);

  const theme = f.deps.themes[0];
  const html = renderStaticPage({ theme, pageId: 'index' });
  assert.ok(html && html.includes(local), "The rendered theme includes the local markup");
  const { head, body } = renderBanner({ mode: 'jini', copy: {},
    client: { contract: 1, policy: 'test', regionMode: 'opt-in', scripts: theme.manifest.scripts } });
  // Observe real script requests without making a network connection.
  const requests: string[] = [];
  const scriptRequests = () => requests.filter(url => url === raw || url === managed);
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
  assert.ok(api, "The preview fixture exposes its API binding");
  const { allowed } = await api.set({ action: 'reject' });
  assert.equal(allowed.analytics || allowed.functional || allowed.marketing, false);
  assert.deepEqual(scriptRequests(), [raw]);
  assert.equal(dom.window.document.body.dataset.ready, 'yes');
  assert.deepEqual(errors, []);
  await api.set({ action: 'accept' });
  assert.deepEqual(scriptRequests(), [raw, managed]);
});

function assertConsentWarning(result: unknown) {
  assert.match((result as { warning: string }).warning, /load without asking visitors for cookie consent/);
}

test('a write warns without including private URL values and keeps the previous revision', async t => {
  const f = themeBatchFixture(t, { files: { 'nav.html': 'original' } });
  const content = '<SCRIPT SRC="https://cdn.example/widget.js?key=private"></SCRIPT>';
  const result = await approve(f, 'theme_write_file', { themeId: 'copy', path: 'nav.html', content }) as {
    warning: string;
    previousRevision: { trashedPath: string };
  };
  assertConsentWarning(result);
  assert.doesNotMatch(result.warning, /private|cdn\.example/);
  assert.equal(f.read('nav.html'), content);
  assert.equal(f.read(result.previousRevision.trashedPath), 'original');
});

test('an edit warns about script and iframe tags in the resulting source', async t => {
  const source = '<iframe src="/player"></iframe>';
  const f = themeBatchFixture(t, { files: { 'home.liquid': source } });
  assertConsentWarning(await approve(f, 'theme_edit_file', edit('home.liquid', 'player', '/video.example/player')));
  assert.equal(f.read('home.liquid'), '<iframe src="//video.example/player"></iframe>');
  assert.ok(existsSync(join(f.themeDir, '.trash')), "The removed markup is retained in theme Trash");
});

test('other markup extensions preserve external script tags and warn', async t => {
  const f = themeBatchFixture(t, { files: {} });
  for (const [path, src] of [['a.hbs', '&#47;&#47;outside.test/x'], ['b.HANDLEBARS', '/\\outside.test/x'], ['c.htm', 'https://outside.test/x']]) {
    const content = `<script src="${src}"></script>`;
    assertConsentWarning(await approve(f, 'theme_write_file', { themeId: 'copy', path, content }));
    assert.equal(f.read(path), content);
  }
});

test('script tags with a base URL or in SVG also warn and keep their source', async t => {
  const f = themeBatchFixture(t, { files: {} });
  for (const content of [
    '<base href="https://cdn.example/"><script src="widget.js"></script>',
    '<svg><script xlink:href="//cdn.example/widget.js"></script></svg>',
  ]) {
    assertConsentWarning(await approve(f, 'theme_write_file', { themeId: 'copy', path: 'nav.html', content }));
    assert.equal(f.read('nav.html'), content);
  }
});

test('local assets and inline code warn, while inert examples and non-markup files only preserve source', async t => {
  const f = themeBatchFixture(t, { files: {} });
  const frame = '<iframe src="//outside.test/x"></iframe>';
  const inert = `<!--${frame}--><template>${frame}</template><textarea>${frame}</textarea>`;
  const active = inert + `<script>const example = '${frame}'</script>` +
    '<script src="../js/menu.js"></script><script src="data:text/javascript,void(0)"></script><iframe src="/preview"></iframe>';
  for (const [path, text, warns] of [
    ['nav.html', active, true],
    ['example.html', inert, false],
    ['main.js', `const example = '${frame}'`, false],
  ] as const) {
    const result = await approve(f, 'theme_write_file', { themeId: 'copy', path, content: text });
    if (warns) assertConsentWarning(result);
    else assert.equal((result as { warning?: string }).warning, undefined);
    assert.equal(f.read(path), text);
  }
});

test('a batch saves all files and attaches the notice to the item containing a direct tag', async t => {
  const f = themeBatchFixture(t, { files: { 'nav.html': 'original' } });
  const content = '<iframe src="//video.example/watch"></iframe>';
  const input = { items: [
    { themeId: 'copy', path: 'nav.html', content: 'changed' },
    { themeId: 'copy', path: 'footer.html', content },
  ] };
  await assert.rejects(f.run('theme_write_file', input), /require approval/);
  assert.equal(f.read('nav.html'), 'original');
  assert.equal(existsSync(join(f.themeDir, 'footer.html')), false);
  const batch = await approve(f, 'theme_write_file', input) as { results: Array<{ ok: boolean; result: { warning?: string } }> };
  assert.equal(f.read('nav.html'), 'changed');
  assert.equal(f.read('footer.html'), content);
  assert.deepEqual(batch.results.map(item => item.ok), [true, true]);
  assert.equal(batch.results[0]?.result.warning, undefined);
  assertConsentWarning(batch.results[1]?.result);
});

test('the card shows literal code and the source and saves only after confirmation', async t => {
  const f = themeBatchFixture(t, { files: { 'nav.html': 'original' } });
  const content = '<script src="https://cdn.example/widget.js?a=1&amp;b=2"></script>';
  const input = { themeId: 'copy', path: 'nav.html', content };
  await assert.rejects(f.run('theme_write_file', input, { emitSurface: async () => f.answer('markup_review_response', 'cancel') }), /not approved/);
  assert.equal(f.read('nav.html'), 'original');
  assert.equal(existsSync(join(f.themeDir, '.trash')), false);
  await f.run('theme_write_file', input, { emitSurface: async emission => {
    const resource = (emission.payload as { resource: { resource: { text: string } } }).resource.resource;
    const dom = new JSDOM(resource.text);
    t.after(() => dom.window.close());
    const values = [...dom.window.document.querySelectorAll('dd')].flatMap(node => node.querySelector('pre')?.textContent ?? []);
    assert.deepEqual(values, [content, 'https://cdn.example/widget.js?a=1&b=2']);
    assert.equal(f.read('nav.html'), 'original');
    f.answer('markup_review_response');
  } });
  assert.equal(f.read('nav.html'), content);
  const changed = content.replace('widget.js', 'updated.js');
  await assert.rejects(f.run('theme_write_file', { ...input, content: changed }), /require approval/);
  assert.equal(f.read('nav.html'), content);
});

test('copy and restore ask before adding markup under another file identity', async t => {
  const content = '<script src="/assets/widget.js"></script>';
  const f = themeBatchFixture(t, { files: { 'nav.html': content } });
  const source = { themeId: 'copy', path: 'nav.html' };
  await assert.rejects(f.run('theme_copy_file', source), /require approval/);
  const copied = await approve(f, 'theme_copy_file', source) as { path: string };
  assert.equal(f.read(copied.path), content);
  const trashed = await f.run('theme_trash_file', source) as { trashedPath: string };
  const restore = { themeId: 'copy', trashedPath: trashed.trashedPath };
  await assert.rejects(f.run('theme_restore_trashed_file', restore), /require approval/);
  assert.equal(f.read(trashed.trashedPath), content);
  await approve(f, 'theme_restore_trashed_file', restore);
  assert.equal(f.read(source.path), content);
});
