/** One sender owns its own claims. Closing a tab or destroying its window releases the stream. */
import { SITE_THEME_PREVIEW_CHANNELS as channels, type SiteThemePreviewRefresh } from './contracts/project.ts';
import type { createSiteThemePreviewSubscriptions } from './site-theme-preview.ts';
interface PreviewSender {
  id: number;
  getURL: () => string;
  once: (name: 'destroyed', listener: () => void) => unknown;
  removeListener: (name: 'destroyed', listener: () => void) => unknown;
  isDestroyed: () => boolean;
  send: (channel: string, frame: SiteThemePreviewRefresh) => void;
}

export function registerSiteThemePreviewIpc(
  { ipcMain, subscriptions, allowed }: {
    ipcMain: {
      handle: (channel: string, listener: (event: { sender: PreviewSender; senderFrame?: { parent: unknown } | null }, input: unknown) => void) => void;
      removeHandler: (channel: string) => void;
    };
    subscriptions: Pick<ReturnType<typeof createSiteThemePreviewSubscriptions>, 'watch'>;
    allowed: (required: { sender: PreviewSender }) => boolean;
  }, _optional = {},
): () => void {
  type Owner = { claims: Map<string, () => void>; destroy: () => void };
  const owners = new Map<PreviewSender, Owner>();
  // Every caller already holds the sender's live owner, and each path removes it (and its destroy
  // hook) before anything else, so an owner is released at most once.
  const release = ({ sender, owner }: { sender: PreviewSender; owner: Owner }, _optional = {}) => {
    owners.delete(sender);
    sender.removeListener('destroyed', owner.destroy);
    for (const off of owner.claims.values()) off();
  };
  ipcMain.handle(channels.watch, ({ sender, senderFrame }, input) => {
    const id = previewSubscriptionId({ input });
    // An iframe inside the trusted window shares its sender, so only a top-level frame may claim a
    // stream (B115) — the admission `owner-store-ipc.ts` applies. A missing frame is unknown origin.
    if (!senderFrame || senderFrame.parent !== null) return;
    if (!allowed({ sender }) || sender.isDestroyed() || !id) return;
    const siteDir = watchSiteDirectory({ input });
    if (siteDir === undefined) return;
    let owner = owners.get(sender);
    if (!owner) {
      const created: Owner = { claims: new Map(), destroy: () => release({ sender, owner: created }) };
      owner = created;
      owners.set(sender, owner); sender.once('destroyed', owner.destroy);
    }
    if (owner.claims.has(id)) return;
    owner.claims.set(id, subscriptions.watch({ siteDir, listener: ({ frame }, _optional = {}) => {
      if (!sender.isDestroyed()) sender.send(channels.event, frame);
    } }));
  });
  ipcMain.handle(channels.unwatch, ({ sender }, input) => {
    const id = previewSubscriptionId({ input });
    if (!id) return;
    const owner = owners.get(sender);
    owner?.claims.get(id)?.(); owner?.claims.delete(id);
    if (owner?.claims.size === 0) release({ sender, owner });
  });
  return () => {
    for (const [sender, owner] of owners) release({ sender, owner });
    ipcMain.removeHandler(channels.watch); ipcMain.removeHandler(channels.unwatch);
  };
}

function previewSubscriptionId({ input }: { input: unknown }): string | undefined {
  if (!input || typeof input !== 'object' || !('subscriptionId' in input)) return undefined;
  const { subscriptionId } = input;
  return typeof subscriptionId === 'string' && /^[\w-]{1,100}$/.test(subscriptionId) ? subscriptionId : undefined;
}

/** Read only a string directory from a watch claim; leave sender trust checks at the boundary.
 * @complexity O(1) time and space.
 */
function watchSiteDirectory({ input }: { input: unknown }, _options = {}): string | undefined {
  if (!input || typeof input !== 'object' || !('siteDir' in input) || typeof input.siteDir !== 'string') return undefined;
  return input.siteDir;
}
