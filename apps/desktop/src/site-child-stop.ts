/** @file The one way this app stops a site's `tovu serve`: Stop, Delete, a closed window and a failed open. */

/**
 * Stop the child, then drop its crash-safety row. A rejected stop keeps the row, so the next launch
 * can still reap a child this process could not confirm was gone.
 *
 * `forget` takes the pid, never the site dir alone: `recordSiteOpened` can leave a still-draining
 * earlier child's row for this same site dir, and a live SIBLING app instance can hold its own row
 * for it. A close by site dir alone would drop those too (D-07).
 *
 * A caller that supervises the child must remove its entry BEFORE this runs, or the supervisor
 * reports the exit the operator asked for as a crash.
 * @complexity O(1) beyond the stop's own drain.
 */
export async function stopSiteChild<P extends number | undefined>(
  { server, forget }: { server: { pid: P; stop: () => Promise<unknown> }; forget: (required: { pid: P }) => void },
  _optional = {},
): Promise<void> {
  await server.stop();
  forget({ pid: server.pid });
}
