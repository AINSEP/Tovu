import type { AgentPauseHoldStore } from "../../agent-pause-gate.js";

/** In-memory hold store for the pause gate and its callers' tests. */
export function createMemoryAgentPauseHoldStore(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): AgentPauseHoldStore {
  const holds = new Map<string, string>();
  return {
    heldSince: async ({ workspaceId }) => holds.get(workspaceId) ?? null,
    hold: async ({ workspaceId, sinceIso }) => { if (!holds.has(workspaceId)) holds.set(workspaceId, sinceIso); },
    release: async ({ workspaceId }) => { holds.delete(workspaceId); },
  };
}
