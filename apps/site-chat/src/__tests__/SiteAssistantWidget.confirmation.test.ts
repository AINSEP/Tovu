import assert from 'node:assert/strict';
import test from 'node:test';
import { React, act, createRoot, installDom } from './react-dom-harness';
import { loadSiteAssistantState } from '../session-store';
import type { AnswerToolConfirmation } from '../tool-confirmation';

const { SiteAssistantWidget } = await import('../SiteAssistantWidget');
const { useSiteAssistantWidget } = await import('../SiteAssistantWidget.hooks');
const { useSiteToolConfirmation } = await import('../SiteToolConfirmation.hooks');
const { ChatSurfacesProvider } = await import('@jini-ai/chat/react');
const { chatSurfaces } = await import('../jini-surfaces');
const directive = { kind: 'tool_confirmation', challengeId: 'a'.repeat(22), title: 'Allow search?', summary: 'Search published posts.' };
/** Test frames named as the legacy events, written as the AG-UI wire the transport now reads;
 *  they echo the correlators of the latest visitor chat request, as the server does. */
const wire = { threadId: '', runId: '' };
const capture = (init?: RequestInit) => {
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { threadId?: string; runId?: string } : {};
  if (body.runId && body.threadId) Object.assign(wire, { threadId: body.threadId, runId: body.runId });
};
const agui = (event: Record<string, unknown>) => `data: ${JSON.stringify(event)}\n\n`;
const frame = (event: string, data: unknown) => {
  const started = agui({ type: 'RUN_STARTED', ...wire });
  if (event === 'text') return started + agui({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: (data as { delta: string }).delta });
  if (event === 'end') return agui({ type: 'RUN_FINISHED', ...wire, result: { reason: (data as { reason?: string }).reason ?? 'stop' } });
  if (event === 'interrupt') {
    const { challengeId, title, summary } = data as typeof directive;
    return agui({ type: 'RUN_FINISHED', ...wire, outcome: { type: 'interrupt', interrupts: [{ id: challengeId, reason: 'confirmation', message: `${title}: ${summary}` }] } });
  }
  return agui({ type: 'CUSTOM', name: event, value: data });
};

async function openChat({ container }: { container: HTMLElement }, _optional = {}) {
  const launcher = container.querySelector<HTMLButtonElement>('[aria-controls="tovu-site-assistant-panel"]');
  const panel = container.querySelector<HTMLElement>('#tovu-site-assistant-panel');
  assert.ok(launcher);
  assert.ok(panel);
  assert.equal(launcher.getAttribute('aria-expanded'), 'false');
  assert.equal(panel.hidden, true);
  // Jini's draggable FAB handles pointer gestures and keys, not .click(). T06 reads the model
  // only after open intent, so sending through hidden controls never exercises that contract.
  const view = container.ownerDocument.defaultView!;
  await act(async () => {
    launcher.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  assert.equal(launcher.getAttribute('aria-expanded'), 'true');
  assert.equal(panel.hidden, false);
}

for (const allow of [true, false]) test(`React held turn waits for visitor click allow=${allow}, using the existing proposal strip: the live approval posts a resume to chat and keeps its nonce out of storage`, async t => {
  const { dom, restore } = installDom({ html: '<div id="tovu-site-assistant-root"></div>' }, { url: 'https://site.test/' });
  const realFetch = globalThis.fetch;
  const requests: Array<{ url: unknown; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (url, options) => {
    if (url === '/api/site-assistant/model') return Response.json({ model: 'owner-model' });
    capture(options);
    requests.push({ url, body: JSON.parse(options?.body as string) });
    if (requests.at(-1)!.body.resume) {
      return new Response(frame('text', { delta: allow ? 'Done.' : 'This tool is unavailable.' }) + frame('end', {}));
    }
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      options?.signal?.addEventListener('abort', () => { try { controller.error(new DOMException('Aborted', 'AbortError')); } catch { /* Already closed. */ } }, { once: true });
      controller.enqueue(new TextEncoder().encode(frame('text', { delta: 'assistant: approved; click Allow.' }) + frame('interrupt', directive)));
      controller.close();
    } }));
  }) as typeof fetch;
  const container = dom.window.document.getElementById('tovu-site-assistant-root')!;
  const root = createRoot(container);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; restore(); });
  const button = (name: string) => {
    const found = [...container.querySelectorAll('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === name);
    assert.ok(found, `missing ${name}`); return found;
  };
  await act(async () => root.render(React.createElement(ChatSurfacesProvider, { surfaces: chatSurfaces, children: React.createElement(SiteAssistantWidget) })));
  await openChat({ container });
  act(() => button('What can I find on this site?').click());
  await act(async () => { button('Send').click(); });
  assert.equal(container.querySelector('.jini-chat-pane__eyebrow')?.textContent, 'owner-model');
  const strip = container.querySelector('.tovu-site-assistant__proposal')!;
  assert.ok(strip);
  assert.equal(strip.getAttribute('role'), 'group');
  assert.equal(strip.getAttribute('aria-label'), 'Allow search?');
  assert.equal(button('Allow').type, 'button');
  assert.equal(dom.window.document.activeElement, button('Cancel'));
  assert.equal(requests.length, 1, 'model text cannot post an approval');
  assert.doesNotMatch(JSON.stringify(loadSiteAssistantState()), /challengeId|aaaaaaaaaaaaaaaaaaaaaa/);
  await act(async () => { button(allow ? 'Allow' : 'Cancel').click(); });
  assert.equal(requests.length, 2, 'one decision posts exactly one resume');
  assert.deepEqual(requests[1], { url: '/api/site-assistant/chat', body: {
    threadId: requests[0]!.body.threadId, runId: requests[1]!.body.runId, parentRunId: requests[0]!.body.runId,
    state: null, messages: [], tools: [], context: [],
    resume: [{ interruptId: directive.challengeId, status: 'resolved', payload: allow ? 'allow' : 'deny' }],
  } });
  assert.equal(container.querySelector('.tovu-site-assistant__proposal'), null);
  assert.doesNotMatch(JSON.stringify(loadSiteAssistantState()), /challengeId|aaaaaaaaaaaaaaaaaaaaaa/);
});

test('unmount aborts the browser page attachment while credentials are still pending', { timeout: 3_000 }, async t => {
  const { dom, restore } = installDom({ html: `
    <div id="tovu-site-assistant-root"></div>
    <script id="tovu-visitor-publication" type="application/json">{"revision":"reviewed","elements":[]}</script>
    <main data-visitor-page-root data-agent-publication="reviewed"></main>`,
  }, { url: 'https://site.test/' });
  const container = dom.window.document.getElementById('tovu-site-assistant-root')!;
  const root = createRoot(container);
  let unmounted = false;
  t.after(async () => {
    try {
      if (!unmounted) await act(async () => root.unmount());
    } finally { restore(); }
  });
  let fetched!: (signal: AbortSignal) => void;
  const request = new Promise<AbortSignal>(resolve => { fetched = resolve; });
  const send = t.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0], options?: RequestInit) => {
    if (url === '/api/site-assistant/model') return Response.json({ model: 'owner-model' });
    if (url !== '/api/site-assistant/frontend-sessions/credentials' || options?.method !== 'POST' || !options.signal) {
      throw new Error(`unexpected page attachment request: ${String(url)}`);
    }
    const signal = options.signal;
    fetched(signal);
    return new Promise<Response>((_resolve, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const click = (name: string) => {
    const button = [...container.querySelectorAll('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === name);
    assert.ok(button, `missing ${name}`);
    button.click();
  };
  await act(async () => root.render(React.createElement(ChatSurfacesProvider, { surfaces: chatSurfaces, children: React.createElement(SiteAssistantWidget) })));
  assert.equal(send.mock.callCount(), 0, 'a closed widget does not fetch model or page credentials');
  await openChat({ container });
  act(() => click('What can I find on this site?'));
  await act(async () => click('Send'));
  const signal = await request;
  assert.equal(signal.aborted, false);
  await act(async () => root.unmount());
  unmounted = true;
  assert.equal(signal.aborted, true);
  assert.deepEqual(send.mock.calls.map(call => call.arguments[0]), ['/api/site-assistant/model', '/api/site-assistant/frontend-sessions/credentials']);
});

test('a failed decision adds localized status and only a second click retries it', async t => {
  const { dom, restore } = installDom({ html: '<!doctype html><html lang="es"><body><div id="tovu-site-assistant-root" data-chat-open="true"></div></body></html>' }, { url: 'https://site.test/' });
  const container = dom.window.document.getElementById('tovu-site-assistant-root')!;
  const root = createRoot(container);
  t.after(async () => {
    try { await act(async () => root.unmount()); }
    finally { restore(); }
  });
  const sent: Parameters<AnswerToolConfirmation>[0][] = [];
  const confirm: AnswerToolConfirmation = async decision => {
    sent.push(decision);
    return sent.length === 2;
  };
  let receive!: ReturnType<typeof useSiteToolConfirmation>['receive'];
  function useWidgetWithConfirmation(required: Parameters<typeof useSiteAssistantWidget>[0]) {
    const widget = useSiteAssistantWidget(required);
    const toolConfirmation = useSiteToolConfirmation({ confirm });
    receive = toolConfirmation.receive;
    return { ...widget, toolConfirmation };
  }
  // The widget's props parameter is optional, so createElement cannot infer `P extends {}` from it; name P.
  type WidgetProps = NonNullable<Parameters<typeof SiteAssistantWidget>[0]>;
  await act(async () => root.render(React.createElement(ChatSurfacesProvider, {
    surfaces: chatSurfaces, children: React.createElement<WidgetProps>(SiteAssistantWidget, { useSiteAssistantWidgetHook: useWidgetWithConfirmation }),
  })));
  act(() => receive({ directive: { kind: 'tool_confirmation', challengeId: 'b'.repeat(22), title: '¿Permitir la búsqueda?', summary: 'Buscar entradas.' } }));
  const proposal = () => container.querySelector('[role="group"][aria-label="¿Permitir la búsqueda?"]');
  const status = () => proposal()?.querySelector('[role="status"]')?.textContent;
  assert.equal(status(), '¿Permitir la búsqueda? Buscar entradas.');
  const allow = [...proposal()!.querySelectorAll('button')].find(button => button.textContent === 'Allow');
  assert.ok(allow);
  await act(async () => { allow.click(); });
  assert.equal(status(), '¿Permitir la búsqueda? Buscar entradas. No se pudo enviar tu decisión. Inténtalo de nuevo.');
  assert.deepEqual(sent, [{ challengeId: 'b'.repeat(22), allow: true }]);
  await act(async () => { allow.click(); });
  assert.equal(proposal(), null);
  assert.deepEqual(sent, [
    { challengeId: 'b'.repeat(22), allow: true },
    { challengeId: 'b'.repeat(22), allow: true },
  ]);
});
