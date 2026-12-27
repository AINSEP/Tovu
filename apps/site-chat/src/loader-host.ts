import { siteAssistantSessionStore } from './session-store';
import { readSiteChatComparisonVariant } from './site-chat-comparison';

type SiteChatLoaderOptions = {
  document?: Document; location?: Pick<Location, 'hash' | 'search'>; events?: Pick<Window, 'addEventListener'>;
  loadState?: typeof siteAssistantSessionStore.load;
};

/** Product bindings only. The build entry supplies Jini after its additive entries are built.
 * Widget assets load only for restored open state or explicit open intent.
 */
export function startSiteChatLoader({ install, loadAssets }: {
  install: (args: { button: HTMLButtonElement; load: () => Promise<void>; open: (args?: { focus?: boolean }) => void;
    resume: boolean; deepLink: boolean; loadingLabel: string; retryLabel: string }) => { activate: (args: Record<string, never>) => Promise<void> };
  loadAssets: (args: { document: Document; scriptUrl: string; styleUrl: string; mount?: HTMLElement }) => Promise<void>;
}, options: SiteChatLoaderOptions = {}): void {
  const document = options.document ?? window.document;
  const location = options.location ?? window.location;
  const events = options.events ?? window;
  const root = document.getElementById('tovu-site-assistant-root');
  const button = document.querySelector<HTMLButtonElement>('[data-jini-chat-loader]');
  if (!root || !button) return;
  const { widget, resume, deepLink } = prepareSiteChatLoadIntent({ document, root, button, location }, options);
  const loader = install({ button, resume, deepLink,
    // The server writes these in the page's language; the English fallback covers markup cached before it did.
    loadingLabel: button.dataset.loadingLabel ?? 'Loading chat…',
    retryLabel: button.dataset.retryLabel ?? 'Chat could not load. Activate to retry.',
    load: () => loadAssets({ document, scriptUrl: `/site-chat/${widget}.js`, styleUrl: `/site-chat/${widget}.css`, mount: root }),
    open: ({ focus = false } = {}) => {
      root.dataset.chatOpen = 'true';
      if (focus) {
        root.dataset.chatFocus = 'true';
        root.dispatchEvent(new (document.defaultView?.Event ?? Event)('jini-chat-open'));
      }
    },
  });

  // Explicit open-chat anchors also work after page load; the loader deduplicates pending loads.
  events.addEventListener('hashchange', () => {
    if (location.hash === '#open-chat') {
      void loader.activate({});
    }
  });
  events.addEventListener('click', event => {
    if (!isUnmodifiedPrimaryClick(event)) return;
    const target = event.target as Element | null;
    const anchor = target?.closest?.('a[href="#open-chat"]');
    if (!anchor || anchor.hasAttribute('download')) return;
    const browsingTarget = anchor.getAttribute('target') ?? document.querySelector('base[target]')?.getAttribute('target');
    if (browsingTarget && browsingTarget.toLowerCase() !== '_self') return;
    event.preventDefault();
    void loader.activate({});
  });
}

function isUnmodifiedPrimaryClick(event: MouseEvent): boolean {
  return !event.defaultPrevented && event.button === 0
    && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

function prepareSiteChatLoadIntent({ document, root, button, location }: {
  document: Document; root: HTMLElement; button: HTMLButtonElement; location: Pick<Location, 'hash' | 'search'>;
}, options: Pick<SiteChatLoaderOptions, 'loadState'> = {}) {
  const comparisonVariant = readSiteChatComparisonVariant({ document });
  const vanilla = (comparisonVariant ?? button.dataset.widget) === 'vanilla';
  const resume = (options.loadState ?? siteAssistantSessionStore.load)({}).open;
  const deepLink = location.hash === '#open-chat' || new URLSearchParams(location.search).get('open-chat') === '1';
  if (resume || deepLink) root.dataset.chatOpen = 'true';
  const widget = vanilla ? 'site-assistant-vanilla' : 'site-assistant';
  // Navigation is terminal. The destination loads chat only for restored open state or explicit intent.
  return { widget, resume, deepLink };
}
