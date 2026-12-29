/** Settings and the chat dock read one server inventory through separate browser caches. This tells
 *  the dock that Settings just rescanned, so it re-reads instead of waiting out its own deadline. */
const listeners = new Set<() => void>();

/** Calls `listener` after each rescan. @returns unsubscribe. */
export function onAgentsRescanned({ listener }: { listener: () => void }, _options: Record<string, never> = {}): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function announceAgentsRescanned(_required: Record<string, never> = {}, _options: Record<string, never> = {}): void {
  for (const listener of listeners) listener();
}
