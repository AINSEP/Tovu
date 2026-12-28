/** One sender owns its own claims. Closing a tab or destroying its window releases the stream. */
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { DesktopIpcFailure } from './contracts/desktop-ipc-failure.ts';
import { recordDesktopIpcFailure } from './desktop-ipc-failure.ts';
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

type PreviewEvent = { sender: PreviewSender; senderFrame?: { parent: unknown } | null };
type Watch = ReturnType<typeof createSiteThemePreviewSubscriptions>['watch'];
type PreviewOwner = { claims: Map<string, () => void>; destroy: () => void };

interface PreviewIpcPorts {
  ipcMain: {
    handle: (channel: string, listener: (event: PreviewEvent, input: unknown) => DesktopIpcFailure | undefined) => void;
    removeHandler: (channel: string) => void;
  };
  subscriptions: { watch: Watch };
  allowed: (required: { sender: PreviewSender }) => boolean;
  reporter?: Pick<ErrorReporter, 'record'>;
}

function getPreviewOwner(
  { owners, sender }: { owners: Map<PreviewSender, PreviewOwner>; sender: PreviewSender }, _optional = {},
): PreviewOwner {
  const existing = owners.get(sender);
  if (existing) return existing;
  const owner: PreviewOwner = { claims: new Map(), destroy: () => {
    owners.delete(sender);
    sender.removeListener('destroyed', owner.destroy);
    // A lost renderer cannot use a teardown notification; each remaining claim still releases.
    for (const off of owner.claims.values()) {
      try { off(); }
      catch (error) {
        // The claim was removed before its underlying stream closed.
        // A failed release must not prevent the remaining claims from being released.
        console.debug("Could not release a disconnected theme preview", describeErrorForLog({ err: error }));
      }
    }
    owner.claims.clear();
  } };
  owners.set(sender, owner);
  try { sender.once('destroyed', owner.destroy); }
  catch (error) { owners.delete(sender); throw error; }
  return owner;
}

function watchPreviewClaim(
  { owner, sender, subscriptions, id, siteDir }: {
    owner: PreviewOwner; sender: PreviewSender; subscriptions: PreviewIpcPorts['subscriptions']; id: string; siteDir: string;
  },
  _optional = {},
): DesktopIpcFailure | undefined {
  if (owner.claims.has(id)) return;
  let failure: DesktopIpcFailure | undefined;
  const isLive = () => !sender.isDestroyed();
  const off = subscriptions.watch({ siteDir, listener: ({ frame }) => {
    if (isLive()) sender.send(channels.event, frame);
  } }, { observeClose: true, isLive, onOpenFailure: fault => { failure = fault; } });
  // A failed opening already has a reference. Leave the claim empty so the handler releases the owner.
  if (failure) return failure;
  owner.claims.set(id, off);
}

export function registerSiteThemePreviewIpc(
  { ipcMain, subscriptions, allowed, reporter }: PreviewIpcPorts, _optional = {},
): () => void {
  const owners = new Map<PreviewSender, PreviewOwner>();
  const admitted = ({ sender, senderFrame }: PreviewEvent): boolean =>
    senderFrame?.parent === null && !sender.isDestroyed() && allowed({ sender });
  ipcMain.handle(channels.watch, (event, input) => {
    const id = previewSubscriptionId({ input });
    const siteDir = watchSiteDirectory({ input });
    if (!id || siteDir === undefined || !admitted(event)) return;
    const { sender } = event;
    let owner: PreviewOwner | undefined;
    try {
      owner = getPreviewOwner({ owners, sender });
      return watchPreviewClaim({ owner, sender, subscriptions, id, siteDir });
    } catch (error) {
      if (!sender.isDestroyed()) return recordDesktopIpcFailure({ reporter, error, operation: 'desktop.preview.watch', code: 'PREVIEW_WATCH_FAILED' });
    } finally { if (owner?.claims.size === 0) owner.destroy(); }
  });
  ipcMain.handle(channels.unwatch, (event, input) => {
    const id = previewSubscriptionId({ input });
    if (!id || !admitted(event)) return;
    const owner = owners.get(event.sender);
    const off = owner?.claims.get(id);
    if (!owner || !off) return;
    owner.claims.delete(id);
    try { off(); }
    catch (error) {
      if (!event.sender.isDestroyed()) return recordDesktopIpcFailure({ reporter, error, operation: 'desktop.preview.unwatch', code: 'PREVIEW_UNWATCH_FAILED' });
    } finally { if (owner.claims.size === 0) owner.destroy(); }
  });
  return () => {
    for (const owner of owners.values()) owner.destroy();
    ipcMain.removeHandler(channels.watch);
    ipcMain.removeHandler(channels.unwatch);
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
