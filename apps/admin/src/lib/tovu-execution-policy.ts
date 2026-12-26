import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";
import type { AdminDeploymentOverview } from "@jini-ai/admin/deployment/api/deployment-api.types";

/** Local CLI is hidden on deployed sites for now (owner 2026-10-07); later an agent could
 * install a CLI (e.g. Claude Code) on the server and this gate can open. The server's existing
 * TOVU_RUNTIME_MODE signal is authoritative; NODE_ENV and browser hostname are not capabilities.
 * Until discovery succeeds, hide entry points rather than briefly offering an unusable runtime.
 * Desktop bridge presence keeps the user's own machine available even with production assets. */
export function localCliAllowed(
  { mode, desktop }: { mode: AdminDeploymentOverview['mode'] | undefined; desktop: boolean },
  _optional = {},
): boolean {
  return desktop || mode === 'local';
}

/** Projection only: never save this value back on mount. Keep both halves for later reopening. */
export function effectiveExecutionConfig(
  { config, allowed }: { config: ExecutionConfig; allowed: boolean }, _optional = {},
): ExecutionConfig {
  return allowed || config.mode === 'byok' ? config : { ...config, mode: 'byok' };
}

/** BYOK fields remain editable without a form round trip silently overwriting the saved mode. */
export function preserveSavedExecutionMode(
  { saved, next, allowed }: { saved: ExecutionConfig; next: ExecutionConfig; allowed: boolean },
  _optional = {},
): ExecutionConfig {
  return allowed || saved.mode === next.mode ? next : { ...next, mode: saved.mode };
}

/** Why Local CLI cannot be picked. `ExecutionTab` receives it as `localCliUnavailableReason`; the
 * switch itself is hidden by `local-cli-policy.css`, so this is a signal, not visible copy. */
export const LOCAL_CLI_HIDDEN_REASON = 'BYOK';
/** The saved choice is Local CLI and the server has not yet said where it runs, so the BYOK form on
 * screen is only a placeholder: nobody chose that endpoint and it must not be contacted. */
export const LOCAL_CLI_UNDECIDED_REASON = 'Checking where this site runs';

export const DEPLOYED_LOCAL_CLI_NOTE = 'Local CLI is hidden on deployed sites for now. BYOK is used; your saved choice is unchanged.';
