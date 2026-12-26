/** Shared CLI listen contracts stay outside the command/listener import graph. */
import type { prepareSiteHttpServing } from "../../server/runtime/boot/site-http-readiness.js";
import type { claimSiteRunning, BootSiteDirResult } from "../../platform/site-dir/index.js";
import type { createServingApp } from "../../server/runtime/composition/serving-app.js";
import type { SiteStore } from "../../server/runtime/composition/open-site-store.js";
import type { registerPluginSdkResolver } from "../../features/plugin-runtime/sdk-resolver.js";

export interface RunServeCommandInput {
  dir: string;
  port?: string;
  workspaceId?: string;
  /**
   * IP address to bind (LAN-bind plan, 2026-09-23). Wins over `TOVU_HOST` — same precedence shape
   * as `--port` over the `PORT` env var, and the same reason: an explicit flag on THIS invocation is
   * a stronger signal than an ambient env var that might be stale or inherited from a parent shell.
   * Unset means "defer to `TOVU_HOST`, then `DEFAULT_LOCAL_BIND_HOST`" — see `resolveBindHost`.
   */
  host?: string;
  /**
   * Print a single-use loopback boot token on stdout once the listener is up, for a launching
   * process to exchange for an admin session (`features/identity/boot-session-token-binding.ts`). Default
   * OFF: an operator running this by hand must never have a secret appear in their terminal, and a
   * server that mints nothing has the redemption route permanently closed.
   */
  emitBootToken?: boolean;
}

export interface RunServeCommandOptional {
  /** Preserve the real boot while allowing per-command resolver and worker lifecycle witnesses. */
  registerPluginSdkResolver?: typeof registerPluginSdkResolver;
  createServingApp?: typeof createServingApp;
  prepareSiteHttpServing?: typeof prepareSiteHttpServing;
  markStartupFailed?: () => void;
}

/** What a `tovu serve` run holds open once `bootSiteDir` has succeeded. */
export interface ServeOwnership {
  runningLease: ReturnType<typeof claimSiteRunning>;
  readonly bootResult: BootSiteDirResult;
  /** The composition's store (`onStoreOpened`); closing it stops the guest-chat sweep first. */
  composedStore: SiteStore | undefined;
  /** Background loops started by `createServingApp`. */
  readonly workers: Array<{ stop(): Promise<void> }>;
  /** Boot passes the composition started and never awaited, which read the store: the legacy
   *  publish-credential tail and `createApp`'s BYOK pass. See `await-boot-work.ts`. */
  readonly bootWork: Array<Promise<unknown>>;
}
