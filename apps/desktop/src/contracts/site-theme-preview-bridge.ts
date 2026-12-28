import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { readDesktopIpcFailure, type DesktopIpcFailure } from "./desktop-ipc-failure.js";
/** Preload's narrow DI adapter: Electron events and credentials never reach the listener. */
import { SITE_THEME_PREVIEW_CHANNELS as channels, type SiteThemePreviewRefresh } from './project.js';

type SiteThemePreviewWatch = (required: {
  siteDir: string;
  listener: (frame: SiteThemePreviewRefresh) => void;
  onFailure?: (failure: DesktopIpcFailure) => void;
}, optional?: {}) => () => void;

export function createSiteThemePreviewBridge(
  { invoke, subscribe }: {
    invoke: (required: { channel: string; input: { subscriptionId: string; siteDir?: string } }, options?: {}) => Promise<unknown>;
    subscribe: (required: { channel: string; listener: (frame: SiteThemePreviewRefresh) => void }, options?: {}) => () => void;
  }, _optional = {},
): SiteThemePreviewWatch {
  let sequence = 0;
  return ({ siteDir, listener, onFailure }, _optional = {}): (() => void) => {
    sequence++;
    const subscriptionId = `theme-preview-${sequence}`;
    let closed = false;
    const detach = subscribe({ channel: channels.event, listener: (frame) => { if (!closed) listener(frame); } });
    const releaseListener = (): void => {
      if (closed) return;
      closed = true;
      detach();
    };
    void invoke({ channel: channels.watch, input: { siteDir, subscriptionId } }).then(value => {
      const failure = readDesktopIpcFailure({ value });
      if (!failure || closed) return;
      releaseListener();
      onFailure?.(failure);
    }, (error: unknown) => {
      console.debug("Could not watch the theme preview", describeErrorForLog({ err: error }));
      releaseListener();
    }).catch((error: unknown) => {
      console.debug("Could not notify the theme preview watcher", describeErrorForLog({ err: error }));
    });
    return () => {
      if (closed) return;
      releaseListener();
      void invoke({ channel: channels.unwatch, input: { subscriptionId } }).then(value => {
        const failure = readDesktopIpcFailure({ value });
        if (failure) onFailure?.(failure);
      }).catch((error: unknown) => {
        console.debug("Could not release the theme preview watch", describeErrorForLog({ err: error }));
      });
    };
  };
}
