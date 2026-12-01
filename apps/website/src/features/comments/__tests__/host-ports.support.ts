import type { CommentsSettings } from "@jini-ai/cms/comments";
import type { Clock, UUID } from "@jini-ai/core/primitives";
import type { SettingsRepoPort } from "../../settings/index.js";
import { createRateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import { createCommentsHostPorts as createLedgerHostPorts, COMMENTS_SUBMIT_PROFILE } from "../index.js";

export const DEFAULT_COMMENTS_SETTINGS: CommentsSettings = {
  enabled: true,
  requireModeration: true,
  maxDepth: 5,
  closeAfterDays: null,
  spamAutoRejectScore: 0.5,
  maxPerIpPerHour: 20,
};

/** Fixed settings belong only to repo-free fixtures; ledger fixtures use the production binding. */
export function createCommentsHostPorts(required: {
  clock: Clock; settingsRepo?: SettingsRepoPort; workspaceId: UUID;
}, optional: { settings?: CommentsSettings } = {}) {
  if (required.settingsRepo) return createLedgerHostPorts({ ...required, settingsRepo: required.settingsRepo });
  const getSettings = async (_workspaceId: UUID): Promise<CommentsSettings> => optional.settings ?? DEFAULT_COMMENTS_SETTINGS;
  return { getSettings, rateLimiter: createRateLimiter({ profile: COMMENTS_SUBMIT_PROFILE, clock: required.clock },
    { getMax: async () => (await getSettings(required.workspaceId)).maxPerIpPerHour }) };
}
