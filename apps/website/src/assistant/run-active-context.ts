/**
 * @file Authenticated daemon mount for the browser screen validated by readRunPageContext.
 * The composition root supplies Jini's createRunActiveContextStore; its multi-run agreement
 * and expiry rules live in packages/daemon/src/http/run-active-context.ts.
 */
import type { Express } from "express";
import type { RunActiveContextStore } from "@jini-ai/daemon/http";

/** The route `@jini-ai/mcp`'s `get_active_context` calls. */
export const ACTIVE_CONTEXT_PATH = "/api/active";

/**
 * Mounts `GET /api/active` on the daemon app. Mount it AFTER `requireAgentDaemonToken`: `jini-mcp`
 * sends the daemon token (`mcp-injection.ts`), and nothing else may read the operator's screen.
 */
export function registerRunActiveContextRoute({ app, store }: { app: Pick<Express, "get">; store: Pick<RunActiveContextStore, "read"> }, _optional: Record<string, never> = {}): void {
  app.get(ACTIVE_CONTEXT_PATH, (_req, res) => {
    res.json(store.read());
  });
}
