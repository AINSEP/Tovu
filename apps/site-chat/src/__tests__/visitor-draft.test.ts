import assert from 'node:assert/strict';
import test from 'node:test';
import { React, act, createRoot, installDom } from './react-dom-harness';

const { SiteAssistantWidget } = await import('../SiteAssistantWidget');
const { ChatSurfacesProvider } = await import('@jini-ai/chat/react');
const { chatSurfaces } = await import('../jini-surfaces');
const { mountSiteVanillaChat } = await import('../vanilla-host');
const { mountVanillaChat } = await import('@jini-ai/chat/vanilla');

async function renderWidget({ host, vanilla }: { host: HTMLElement; vanilla: boolean }) {
  if (vanilla) {
    mountSiteVanillaChat({ mount: mountVanillaChat });
    return () => host.replaceChildren();
  }
  const root = createRoot(host);
  await act(async () => root.render(React.createElement(ChatSurfacesProvider, {
    surfaces: chatSurfaces, children: React.createElement(SiteAssistantWidget),
  })));
  return () => act(() => root.unmount());
}

for (const vanilla of [false, true]) test(`visitor draft survives reload until discarded (${vanilla ? 'vanilla' : 'React'})`, async () => {
  const { dom, restore } = installDom({ html: '<div id="tovu-site-assistant-root" data-chat-open="true"></div>' });
  const host = dom.window.document.getElementById('tovu-site-assistant-root')!;
  const input = () => host.querySelector('textarea')!;
  const click = (name: string) => {
    const button = Array.from(host.querySelectorAll('button')).find(node => (node.getAttribute('aria-label') ?? node.textContent) === name);
    assert.ok(button, name);
    act(() => button.click());
  };
  let cleanup = await renderWidget({ host, vanilla });
  const reload = async () => {
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    cleanup();
    cleanup = await renderWidget({ host, vanilla });
  };
  try {
    const question = 'What can I find on this site?';
    click(question);
    assert.equal(input().value, question);
    await reload();
    assert.equal(input().value, question);
    click('New thread');
    click('Discard draft');
    assert.equal(input().value, '');
    await reload();
    assert.equal(input().value, '');
  } finally {
    cleanup();
    restore();
  }
});
