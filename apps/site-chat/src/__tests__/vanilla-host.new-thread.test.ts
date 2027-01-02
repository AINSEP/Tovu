import assert from 'node:assert/strict';
import test from 'node:test';
import { mountVanillaChat } from '@jini-ai/chat/vanilla';
import { installDom } from './react-dom-harness';
import { createSiteVanillaArgs } from '../vanilla-host';

const flush = () => new Promise(resolve => setImmediate(resolve));
const agui = (event: Record<string, unknown>) => `data: ${JSON.stringify(event)}\n\n`;

for (const answering of [false, true]) test(`New thread clears a live confirmation card${answering ? ' even while its answer is still being sent' : ''}`, async t => {
  const { dom, restore } = installDom({ html: '<div id="tovu-site-assistant-root"></div>' }, { url: 'https://site.test/' });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url, options) => {
    const body = JSON.parse(options?.body as string) as { threadId: string; runId: string; resume?: unknown };
    // The answer never comes back, so the card's decision stays in flight.
    if (body.resume) return new Promise<Response>(() => {});
    const wire = { threadId: body.threadId, runId: body.runId };
    return new Response(agui({ type: 'RUN_STARTED', ...wire }) + agui({ type: 'RUN_FINISHED', ...wire,
      outcome: { type: 'interrupt', interrupts: [{ id: 'a'.repeat(22), reason: 'confirmation', message: 'Allow search?: Search published posts.' }] } }));
  }) as typeof fetch;
  const element = dom.window.document.getElementById('tovu-site-assistant-root')!;
  const widget = mountVanillaChat(createSiteVanillaArgs({ element }), { initialOpen: true });
  t.after(() => { widget.unmount(); globalThis.fetch = realFetch; restore(); });
  await widget.controller.send({ text: 'Search please' });
  await flush();
  const strip = element.querySelector<HTMLElement>('.jini-chat-vanilla__tool-confirmation')!;
  const button = (label: string) => [...element.querySelectorAll('button')].find(row => row.textContent === label)!;
  assert.equal(strip.hidden, false);
  if (answering) { button('Allow').click(); await flush(); assert.equal(strip.hidden, false); }
  button('New thread').click();
  button('Discard chat').click();
  await flush();
  assert.deepEqual(widget.controller.getState({}).messages, []);
  assert.equal(strip.hidden, true);
  assert.equal(strip.querySelectorAll('button').length, 1, 'the card took its own Cancel button with it');
  assert.equal(strip.textContent?.includes('Allow search?'), false);
});
