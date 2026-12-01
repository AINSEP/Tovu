/** Exact sites-home sender admission shared by live chat and its wiring tests. */
/** The sender shape this check reads; Electron's `WebContents` satisfies it. */
export interface SitesHomeSender { getURL(): string; getType(): string; isDestroyed(): boolean }

/** True only for a live sites-home WINDOW at exactly `shellUrl`. @complexity O(url length). */
export function isSitesHomeMainFrame({ sender, shellUrl }: { sender: SitesHomeSender; shellUrl: string }, _optional: Record<string, never> = {}): boolean {
  return !sender.isDestroyed() && sender.getType() === "window" && sender.getURL() === shellUrl;
}

