/**
 * The three standalone build entries, imported for real into the isolated jsdom page
 * (`react-dom-harness.ts`): each must wire its product bindings into the page the moment it loads.
 * Stylesheet imports are the bundler's job, so a module hook resolves `.css` to an empty module here
 * (Vite emits them as separate assets; nothing in the entries reads them).
 */
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { act, installDom } from './react-dom-harness';

const cssHooks = registerHooks({
  load(url, context, nextLoad) {
    if (/\.css(\?|$)/.test(url)) return { format: 'module', source: '', shortCircuit: true };
    // Node validates each nextLoad result before returning it to this hook. Its CommonJS
    // fast path may omit source, so provide those file bytes before calling that path.
    if (context.format === 'commonjs' && url.startsWith('file:')) {
      return { format: context.format, source: readFileSync(new URL(url)), shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
after(() => cssHooks.deregister());

const ROOT = '<div id="tovu-site-assistant-root"></div>';
const settle = (ms = 50) => new Promise(resolve => setTimeout(resolve, ms));

test('the entry loader preserves real CommonJS dependency exports', t => {
  const directory = mkdtempSync(join(tmpdir(), 'site-chat-entry-commonjs-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'dependency.cjs');
  writeFileSync(filename, 'module.exports = { label: "entry dependency", revision: 17 };');
  const require = createRequire(import.meta.url);
  assert.deepEqual(require(filename), { label: 'entry dependency', revision: 17 });
});

test('loader-entry binds the lazy loader to the page button; activating it loads the React widget assets', async t => {
  const { dom, restore } = installDom({ html: `<!doctype html><body>${ROOT}<button data-jini-chat-loader>Chat</button></body>` }, { url: 'https://example.test/' });
  t.after(restore);
  await import('../loader-entry');
  assert.equal(dom.window.document.querySelector('link[href="/site-chat/site-assistant.css"]'), null, 'nothing loads before activation');
  dom.window.document.querySelector('button')!.click();
  await settle();
  assert.ok(dom.window.document.querySelector('link[href="/site-chat/site-assistant.css"]'), 'activation inserts the widget stylesheet');
});

test('vanilla-entry mounts the vanilla widget into the page root', async t => {
  const { dom, restore } = installDom({ html: `<!doctype html><body>${ROOT}</body>` }, { url: 'https://example.test/' });
  t.after(restore);
  await import('../vanilla-entry');
  const root = dom.window.document.getElementById('tovu-site-assistant-root')!;
  assert.ok(root.children.length > 0, 'the widget rendered into the root');
});

test('main creates a missing React root, installs the host font, and reuses an existing root', async t => {
  const { dom, restore } = installDom({ html: '<!doctype html><html><body></body></html>' }, { url: 'https://example.test/' });
  t.after(restore);
  let main!: typeof import('../main');
  // Flush the self-mount before asserting, and unmount before restoring browser globals.
  // Otherwise React's scheduled work can outlive this document and crash the next test.
  await act(async () => { main = await import('../main'); });
  try {
    const el = dom.window.document.getElementById('tovu-site-assistant-root')!;
    assert.ok(el.children.length > 0);
    assert.equal('executeDrainedAction' in main, false);
    assert.equal(el.querySelector('button[aria-label="Chat with this site"]')?.getAttribute('aria-controls'), 'tovu-site-assistant-panel');
    assert.equal(dom.window.document.head.querySelector('link[data-jini-remixicon]')?.getAttribute('href'), '/site-chat/remixicon.css');
  } finally {
    await act(async () => { main.mountedRoot.unmount(); });
  }

  const existing = dom.window.document.getElementById('tovu-site-assistant-root')!;
  existing.dataset.chatOpen = 'true';
  let secondRoot!: ReturnType<typeof main.mount>;
  await act(async () => { secondRoot = main.mount(); });
  try {
    assert.equal(dom.window.document.querySelectorAll('#tovu-site-assistant-root').length, 1);
    assert.equal(dom.window.document.getElementById('tovu-site-assistant-root'), existing);
    assert.equal(existing.querySelector('[role="dialog"]')?.hasAttribute('hidden'), false);
  } finally {
    await act(async () => { secondRoot.unmount(); });
  }
});
