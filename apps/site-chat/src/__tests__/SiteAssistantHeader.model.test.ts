import assert from 'node:assert/strict';
import test from 'node:test';
import { React, act, createRoot, installDom } from './react-dom-harness';

const { SiteAssistantHeader } = await import('../SiteAssistantHeader');
const { useSiteAssistantHeader } = await import('../SiteAssistantHeader.hooks');

test('the visitor header shows the configured model as text and preserves reset confirmation', async t => {
  const { dom, restore } = installDom();
  const container = dom.window.document.getElementById('root')!;
  const root = createRoot(container);
  t.after(async () => { await act(async () => root.unmount()); restore(); });
  let answer!: (model: string | null) => void;
  const pending = new Promise<string | null>(resolve => { answer = resolve; });
  let reads = 0;
  const readModel = () => { reads++; return pending; };
  const useHeader = (required: Parameters<typeof useSiteAssistantHeader>[0]) => useSiteAssistantHeader(required, { readModel });
  let resets = 0;
  await act(async () => root.render(React.createElement(SiteAssistantHeader, {
    title: 'Ask this site', hasMessages: true, onReset: () => { resets++; }, useSiteAssistantHeaderHook: useHeader,
  })));
  assert.equal(container.querySelector('.jini-chat-pane__eyebrow'), null, 'do not guess a model while loading');
  act(() => container.querySelector<HTMLButtonElement>('button')!.click());
  assert.equal(resets, 0);
  assert.equal(dom.window.document.activeElement?.textContent, 'Cancel');
  const model = '<img src=x onerror=alert(1)> owner-model';
  await act(async () => answer(model));
  assert.equal(container.querySelector('.jini-chat-pane__eyebrow')?.textContent, model);
  assert.equal(container.querySelector('img'), null, 'model IDs never become markup');
  assert.equal(container.querySelector('.jini-chat-pane__title')?.textContent, 'Ask this site');
  assert.equal(container.querySelector('select'), null, 'the visitor gets a label, never a model picker');
  assert.equal(resets, 0);
  assert.ok(container.querySelector('.jini-chat-embed__reset-confirm'));
  assert.equal(container.querySelector('.jini-chat-pane__eyebrow')?.textContent, model);
  assert.equal(dom.window.document.activeElement?.textContent, 'Cancel');
  assert.equal(reads, 1, 'confirmation renders do not refetch metadata');
});

for (const outcome of ['unavailable', 'rejects'] as const) {
  test(`model lookup ${outcome} leaves the visitor header usable`, async t => {
    const { dom, restore } = installDom();
    const container = dom.window.document.getElementById('root')!;
    const root = createRoot(container);
    t.after(async () => { await act(async () => root.unmount()); restore(); });
    const readModel = async () => {
      if (outcome === 'rejects') throw new Error('metadata unavailable');
      return null;
    };
    const useHeader = (required: Parameters<typeof useSiteAssistantHeader>[0]) => useSiteAssistantHeader(required, { readModel });
    let resets = 0;
    await act(async () => root.render(React.createElement(SiteAssistantHeader, {
      title: 'Ask this site', hasMessages: false, onReset: () => { resets++; }, useSiteAssistantHeaderHook: useHeader,
    })));
    assert.equal(container.querySelector('.jini-chat-pane__eyebrow'), null);
    act(() => container.querySelector<HTMLButtonElement>('button')!.click());
    assert.equal(resets, 1);
  });
}

test('unmount aborts the pending model read and ignores a late result', async () => {
  const { dom, restore } = installDom();
  const container = dom.window.document.getElementById('root')!;
  const root = createRoot(container);
  let signal!: AbortSignal;
  let answer!: (model: string | null) => void;
  const pending = new Promise<string | null>(resolve => { answer = resolve; });
  const readModel = (required: { signal: AbortSignal }) => { signal = required.signal; return pending; };
  const useHeader = (required: Parameters<typeof useSiteAssistantHeader>[0]) => useSiteAssistantHeader(required, { readModel });
  try {
    await act(async () => root.render(React.createElement(SiteAssistantHeader, {
      title: 'Ask this site', hasMessages: false, onReset: () => {}, useSiteAssistantHeaderHook: useHeader,
    })));
    assert.equal(signal.aborted, false);
    await act(async () => root.unmount());
    assert.equal(signal.aborted, true);
    await act(async () => answer('late-model'));
    assert.equal(container.textContent, '');
  } finally { restore(); }
});

test('only open intent reads the model; reopening refreshes and ignores an obsolete response', async t => {
  const { dom, restore } = installDom();
  const container = dom.window.document.getElementById('root')!;
  const root = createRoot(container);
  t.after(async () => { await act(async () => root.unmount()); restore(); });
  const reads: Array<{ signal: AbortSignal; answer: (model: string | null) => void }> = [];
  const readModel = ({ signal }: { signal: AbortSignal }) => new Promise<string | null>(answer => reads.push({ signal, answer }));
  const useHeader = (required: Parameters<typeof useSiteAssistantHeader>[0]) => useSiteAssistantHeader(required, { readModel });
  const render = async ({ open }: { open: boolean }, _optional = {}) => act(async () => root.render(React.createElement(SiteAssistantHeader, {
    title: 'Ask this site', hasMessages: false, open, onReset: () => {}, useSiteAssistantHeaderHook: useHeader,
  })));
  await render({ open: false });
  assert.equal(reads.length, 0);
  await render({ open: true });
  assert.equal(reads.length, 1);
  await render({ open: false });
  assert.equal(reads[0]!.signal.aborted, true);
  await render({ open: true });
  assert.equal(reads.length, 2);
  await act(async () => reads[1]!.answer('owner-next-model'));
  assert.equal(container.querySelector('.jini-chat-pane__eyebrow')?.textContent, 'owner-next-model');
  await act(async () => reads[0]!.answer('obsolete-model'));
  assert.equal(container.querySelector('.jini-chat-pane__eyebrow')?.textContent, 'owner-next-model');
});
