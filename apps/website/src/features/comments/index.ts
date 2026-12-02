/**
 * Tovu's comment ledger and limiter binding. Jini owns effective defaults and the comment lifecycle.
 * Read settings on every call so operator edits apply without restarting or replenishing budgets.
 */
import type { Clock as ClockPort, UUID } from "@jini-ai/core/primitives";
import type { CommentsModuleDeps, CommentsSettings } from "@jini-ai/cms/comments";
import type { SettingsRepoPort } from "../settings/index.js";
import { createRateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import type { RateLimitProfile } from "@jini-ai/core/contracts/site/http-kit-rate-limit";
import { getCommentsSettings } from "@jini-ai/cms/comments/site/settings";

/** api.spec-style profile, mirroring `FORMS_SUBMIT_PROFILE`'s shape/magnitude for a comparable public write endpoint. */
export const COMMENTS_SUBMIT_PROFILE: RateLimitProfile = { windowSeconds: 3600, max: 20, burst: 0 };

/** Builds one limiter and a live settings resolver for the host composition roots.
 * Ledger reads use Jini's defaults for missing keys; lookup errors propagate.
 * @returns Required Jini getSettings and rateLimiter ports.
 * @complexity O(1) setup; each settings read inherits the ledger's work.
 * @example createCommentsHostPorts({ clock, settingsRepo, workspaceId }, {})
 */
export function createCommentsHostPorts(
  required: { clock: ClockPort; settingsRepo: SettingsRepoPort; workspaceId: UUID },
  _optional: Record<string, never> = {},
): Pick<CommentsModuleDeps, "getSettings" | "rateLimiter"> {
  const getSettings = async (workspaceId: UUID): Promise<CommentsSettings> =>
    getCommentsSettings({ settingsRepo: required.settingsRepo }, { workspaceId });

  // Keep the limiter/store for the workspace's lifetime. Rebuilding after a setting edit would
  // silently replenish every IP's spent budget (and split concurrent checks between queues).
  const rateLimiter = createRateLimiter(
    { profile: COMMENTS_SUBMIT_PROFILE, clock: required.clock },
    { getMax: async () => (await getSettings(required.workspaceId)).maxPerIpPerHour },
  );
  return { getSettings, rateLimiter };
}
