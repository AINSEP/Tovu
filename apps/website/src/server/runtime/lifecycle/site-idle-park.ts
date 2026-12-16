/** Site-serving intake fence: the express adapter and the restart copy over `@jini-ai/server`'s idle park. */
import type { SiteIdleRequest } from "@tovu/contracts/daemon-connection";
import type { RequestHandler } from "express";
import { createIdlePark } from "@jini-ai/server/shutdown/idle-park";
import { SITE_SLEEP_EXIT_CODE } from "@tovu/contracts/daemon-exit-codes";

/** Inject the ledger, the shared finalizer and the existing graceful stop. Uncertainty is busy.
 * Any HTTP request holds intake until finish or close. Disconnected handlers that keep working
 * remain protected by their finalizer, ledger or domain-job owner.
 * @returns Middleware to mount before every route and a private-channel idle operation.
 * @example const park = createSiteIdlePark({ hasActiveRuns, hasBackgroundWork, activeCount, stop }); app.use(park.middleware);
 * @complexity O(1) request state; an eligible probe uses up to two bounded existence queries.
 */
export function createSiteIdlePark({ hasActiveRuns, hasBackgroundWork, activeCount, idleForMs, stop }: {
  hasActiveRuns: () => Promise<boolean>; hasBackgroundWork: () => Promise<boolean>; activeCount: () => number;
  idleForMs?: () => number;
  stop: (input: { exitCode: number }) => void;
}, _optional = {}) {
  // Jini checks this synchronously again after the ledger probes, immediately before fencing.
  let quietMs: number | undefined;
  const park = createIdlePark({ hasActiveRuns, hasBackgroundWork, stop, exitCode: SITE_SLEEP_EXIT_CODE,
    activeCount: () => {
      const runs = activeCount();
      if (runs || quietMs === undefined) return runs;
      return (idleForMs?.() ?? -1) >= quietMs ? 0 : 1;
    },
  });
  const middleware: RequestHandler = (_req, res, next) => {
    const release = park.admit();
    if (!release) { res.status(503).json({ error: "This site is restarting. Try again in a moment." }); return; }
    res.once("finish", release);
    res.once("close", release);
    next();
  };
  return { middleware, async stopIfIdle({ inspectOnly, rssQuietMs }: SiteIdleRequest = {}, _options = {}) {
    if (inspectOnly) return { idle: false, activeRuns: activeCount() };
    if (quietMs !== undefined) return { idle: false };
    quietMs = rssQuietMs;
    try { return await park.stopIfIdle(); }
    finally { quietMs = undefined; }
  } };
}
