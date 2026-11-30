import { useEffect, useMemo, useState } from 'react';
import { createSiteChatI18n } from './site-chat-i18n';
import { readSiteAssistantModel } from './site-assistant-model';

/** Bind host copy and consume confirmation Escape before the containing dialog closes. O(1). */
export function useSiteAssistantHeader({ hasMessages, open = true }: { hasMessages: boolean; open?: boolean },
  { document: page = document, readModel = readSiteAssistantModel } = {}) {
  const [model, setModel] = useState<string | null>(null);
  useEffect(() => {
    setModel(null);
    if (!open) return;
    const controller = new AbortController();
    // A hidden ChatPane stays mounted to preserve the transcript. Only open intent fetches
    // metadata; reopening retries a failed lookup and picks up the owner's new saved model.
    void readModel({ signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setModel(value);
    }).catch(() => {});
    return () => controller.abort();
  }, [open, readModel]);
  return useMemo(() => {
    const { t } = createSiteChatI18n({ document: page });
    const keyboard = { subscribe: ({ onEscape }: { onEscape: () => void }) => {
      const view = page.defaultView;
      const handler = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onEscape();
      };
      view?.addEventListener('keydown', handler, true);
      return () => view?.removeEventListener('keydown', handler, true);
    } };
    return { t, keyboard, copy: { eyebrow: model ?? '', newThread: t('New thread'), cancel: t('Cancel'), discard: t(hasMessages ? 'Discard chat' : 'Discard draft') } };
  }, [page, hasMessages, model]);
}
